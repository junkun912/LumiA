"""JWT authentication and LumiA user-role authorization for API Lambda handlers."""
from __future__ import annotations
import json
import logging
import os
import urllib.error
import urllib.request
from functools import lru_cache
from typing import Any
import boto3
import jwt
from botocore.config import Config
from botocore.exceptions import ClientError
from jwt import PyJWKClient
from jwt.exceptions import InvalidTokenError, PyJWKClientError

logger = logging.getLogger(__name__)

class Unauthorized(Exception):
    """The request has no valid access token."""

class Forbidden(Exception):
    """The authenticated token lacks the required scope or role."""

class AuthUnavailable(Exception):
    """Authentication configuration or the OIDC key service is unavailable."""

def _required_env(name: str) -> str:
    value = os.environ.get(name, "").strip()
    if not value:
        raise AuthUnavailable(f"Missing required environment variable: {name}")
    return value

def _allowed_roles() -> frozenset[str]:
    roles = frozenset(
        role.strip()
        for role in _required_env("ALLOWED_ROLES").split(",")
        if role.strip()
    )
    if not roles:
        raise AuthUnavailable("ALLOWED_ROLES must contain at least one role")
    return roles

@lru_cache(maxsize=1)
def _jwks_client() -> PyJWKClient:
    issuer = _required_env("AUTH_ISSUER").rstrip("/")
    discovery_url = f"{issuer}/.well-known/openid-configuration"
    request = urllib.request.Request(discovery_url, headers={"Accept": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=3) as response:
            discovery = json.loads(response.read().decode("utf-8"))
    except (urllib.error.URLError, TimeoutError, OSError, ValueError, UnicodeDecodeError) as exc:
        raise AuthUnavailable("OIDC discovery is unavailable") from exc
    if not isinstance(discovery, dict) or discovery.get("issuer", "").rstrip("/") != issuer:
        raise AuthUnavailable("OIDC discovery issuer does not match AUTH_ISSUER")
    jwks_uri = discovery.get("jwks_uri")
    if not isinstance(jwks_uri, str) or not jwks_uri.startswith("https://"):
        raise AuthUnavailable("OIDC discovery returned an invalid JWKS URI")
    return PyJWKClient(jwks_uri, cache_jwk_set=True, lifespan=300, timeout=3)

def _get_authorization_header(event: dict[str, Any]) -> str:
    headers = event.get("headers") or {}
    if not isinstance(headers, dict):
        raise Unauthorized()
    value = next(
        (v for k, v in headers.items() if isinstance(k, str) and k.lower() == "authorization"),
        None,
    )
    if not isinstance(value, str):
        raise Unauthorized()
    scheme, separator, token = value.strip().partition(" ")
    if not separator or scheme.lower() != "bearer" or not token.strip():
        raise Unauthorized()
    return token.strip()

def _check_introspection(token: str, claims: dict[str, Any]) -> None:
    """Require a currently active shared-auth session for every protected request."""
    function_name = _required_env("INTROSPECTION_FUNCTION")
    try:
        client = boto3.client(
            "lambda",
            config=Config(
                connect_timeout=3,
                read_timeout=5,
                retries={"max_attempts": 0},
            ),
        )
        result = client.invoke(
            FunctionName=function_name,
            InvocationType="RequestResponse",
            Payload=json.dumps({"token": token}).encode("utf-8"),
        )
        if result.get("StatusCode") != 200 or result.get("FunctionError"):
            raise AuthUnavailable("Introspection invocation failed")
        payload_stream = result.get("Payload")
        if payload_stream is None:
            raise AuthUnavailable("Introspection response has no Payload")
        raw_payload = payload_stream.read()
        response = json.loads(raw_payload.decode("utf-8"))
    except AuthUnavailable:
        raise
    except ClientError as exc:
        error = exc.response.get("Error", {})
        request_id = exc.response.get("ResponseMetadata", {}).get("RequestId", "-")
        logger.error(
            "Introspection invoke failed; errorCode=%s errorMessage=%s requestId=%s",
            error.get("Code", "UNKNOWN"),
            str(error.get("Message", ""))[:500],
            request_id,
        )
        raise AuthUnavailable("Introspection service is unavailable") from exc
    except Exception as exc:
        logger.error("Introspection invocation or response failed; exceptionType=%s", type(exc).__name__)
        raise AuthUnavailable("Introspection service is unavailable") from exc

    if not isinstance(response, dict) or type(response.get("active")) is not bool:
        raise AuthUnavailable("Introspection response is malformed")
    if response["active"] is False:
        raise Unauthorized()
    if not isinstance(response.get("sub"), str) or "profile_version" not in response:
        raise AuthUnavailable("Introspection response is missing required fields")

    jwt_version = claims.get("profile_version")
    response_version = response["profile_version"]
    if (
        response["sub"] != claims.get("sub")
        or type(response_version) is not type(jwt_version)
        or response_version != jwt_version
    ):
        raise Unauthorized()


def authenticate_user(event: dict[str, Any]) -> dict[str, Any]:
    """Verify the access JWT, shared-auth session, and LumiA user role."""
    token = _get_authorization_header(event)
    issuer = _required_env("AUTH_ISSUER").rstrip("/")
    try:
        key = _jwks_client().get_signing_key_from_jwt(token)
        claims = jwt.decode(
            token,
            key.key,
            algorithms=["RS256"],
            issuer=issuer,
            audience=_required_env("API_AUDIENCE"),
            leeway=0,
            options={"require": [
                "exp", "iss", "aud", "sub", "client_id",
                "token_use", "scope", "roles", "profile_version",
            ]},
        )
    except PyJWKClientError as exc:
        logger.warning("OIDC signing key lookup failed")
        raise AuthUnavailable("OIDC signing keys are unavailable") from exc
    except InvalidTokenError as exc:
        raise Unauthorized() from exc
    if not isinstance(claims, dict):
        raise Unauthorized()
    subject = claims.get("sub")
    if not isinstance(subject, str) or not subject.strip():
        raise Unauthorized()
    if claims.get("token_use") != "access":
        raise Unauthorized()
    if claims.get("client_id") != _required_env("AUTH_CLIENT_ID"):
        raise Unauthorized()
    scopes = claims.get("scope")
    if not isinstance(scopes, str):
        raise Unauthorized()
    if _required_env("AUTH_SCOPE") not in scopes.split():
        raise Forbidden()
    roles = claims.get("roles")
    if not isinstance(roles, list) or not all(
        isinstance(role, str) and role for role in roles
    ):
        raise Unauthorized()
    _check_introspection(token, claims)
    if not _allowed_roles().intersection(roles):
        raise Forbidden()
    return claims

def auth_error(error: Exception) -> tuple[int, str, str]:
    if isinstance(error, Unauthorized):
        return 401, "UNAUTHORIZED", "ログイン状態を確認してください。"
    if isinstance(error, Forbidden):
        return 403, "FORBIDDEN", "この操作を行う権限がありません。"
    return 503, "AUTH_UNAVAILABLE", "認証設定または認証サービスを利用できません。"