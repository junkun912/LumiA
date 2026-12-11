"""LumiA-Question production handler.

Authenticates each request with the shared OIDC access token and Introspection,
applies access-level filtering, checks the user account, runs Bedrock Guardrails
and Knowledge Base retrieval, then persists the result.
"""
from __future__ import annotations

import json
import logging
import os
import re
import time
import uuid
from typing import Any, Mapping

import boto3
from boto3.dynamodb.types import TypeSerializer
from botocore.exceptions import BotoCoreError, ClientError
from authorization import (
    AuthUnavailable,
    Forbidden,
    Unauthorized,
    authenticate_user,
    auth_error,
)

logger = logging.getLogger()
logger.setLevel(logging.INFO)

REGION = os.getenv("AWS_REGION", "ap-northeast-1")
TABLE_NAMES = {
    "question": os.getenv("QUESTION_TABLE", "LumiA-Question"),
    "answer": os.getenv("ANSWER_TABLE", "LumiA-Answer"),
    "error": os.getenv("ERROR_TABLE", "LumiA-Error"),
    "unanswered": os.getenv("UNANSWERED_TABLE", "LumiA-Unanswered"),
    "usage": os.getenv("USAGE_TABLE", "LumiA-Usage"),
    "user": os.getenv("USER_TABLE", "LumiA-User"),
}

dynamodb = boto3.resource("dynamodb", region_name=REGION)
# Use a standalone low-level client for manually serialized transaction items.
dynamodb_client = boto3.client("dynamodb", region_name=REGION)
bedrock_agent = boto3.client("bedrock-agent-runtime", region_name=REGION)
bedrock_runtime = boto3.client("bedrock-runtime", region_name=REGION)

MAX_QUESTION_LENGTH = 1000
MAX_CONTEXT_CHARS = 12000
MAX_RESULTS = 5
PII_PATTERNS = (
    re.compile(r"[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}", re.IGNORECASE),
    re.compile(r"(?:\+81[- ]?|0)(?:\d[- ]?){8,10}\d"),
)


def response(status: int, payload: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "statusCode": status,
        "headers": {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
        },
        "body": json.dumps(payload, ensure_ascii=False),
    }


CORS_ALLOWED_ORIGINS = {
    origin.strip()
    for origin in os.getenv("CORS_ALLOWED_ORIGINS", "").split(",")
    if origin.strip()
}


def request_origin(event: Mapping[str, Any]) -> str | None:
    headers = event.get("headers") or {}
    origin = next(
        (
            value
            for key, value in headers.items()
            if isinstance(key, str) and key.lower() == "origin"
        ),
        None,
    )
    if isinstance(origin, str) and origin in CORS_ALLOWED_ORIGINS:
        return origin
    return None


def response_with_cors(
    event: Mapping[str, Any],
    status: int,
    payload: Mapping[str, Any],
) -> dict[str, Any]:
    result = response(status, payload)
    origin = request_origin(event)
    if origin:
        result["headers"].update({
            "Access-Control-Allow-Origin": origin,
            "Access-Control-Allow-Methods": "OPTIONS,POST",
            "Access-Control-Allow-Headers": "Content-Type,Authorization",
            "Vary": "Origin",
        })
    return result


def read_body(event: Mapping[str, Any]) -> Mapping[str, Any] | None:
    body = event.get("body")
    if isinstance(body, str):
        try:
            body = json.loads(body)
        except json.JSONDecodeError:
            return None
    return body if isinstance(body, Mapping) else None


def access_level_for_roles(roles: list[str]) -> str:
    """Map verified authorization roles to the Knowledge Base access filter."""
    normalized = {role.strip().casefold() for role in roles if isinstance(role, str)}
    if normalized.intersection({"instructors", "instructor"}):
        return "instructor"
    return "student"


def search_levels(role: str) -> list[str]:
    if role == "instructor":
        return ["public", "student", "instructor"]
    return ["public", "student"]


def safe_policy_actions(node: Any, path: str = "assessment") -> list[dict[str, str]]:
    """Summarize policy actions without logging matched PII or text."""
    actions: list[dict[str, str]] = []
    if isinstance(node, Mapping):
        action = node.get("action")
        if action:
            item = {"path": path, "action": str(action)}
            if node.get("type"):
                item["type"] = str(node["type"])
            if node.get("name"):
                item["name"] = str(node["name"])
            actions.append(item)
        for key, value in node.items():
            if key in {"match", "text", "modelOutput", "actionReason"}:
                continue
            actions.extend(safe_policy_actions(value, f"{path}.{key}"))
    elif isinstance(node, list):
        for index, value in enumerate(node):
            actions.extend(safe_policy_actions(value, f"{path}[{index}]"))
    return actions


def log_guardrail_result(source: str, result: Mapping[str, Any], request_id: str) -> None:
    logger.info(
        "GUARDRAIL_ASSESSMENT %s",
        json.dumps({
            "source": source,
            "action": result.get("action", "UNKNOWN"),
            "policyActions": safe_policy_actions(result.get("assessments") or []),
            "requestId": request_id,
        }, ensure_ascii=False),
    )


def apply_guardrail(text: str, source: str) -> dict[str, Any]:
    return bedrock_runtime.apply_guardrail(
        guardrailIdentifier=os.environ["GUARDRAIL_ID"],
        guardrailVersion=os.environ["GUARDRAIL_VERSION"],
        source=source,
        content=[{"text": {"text": text}}],
        outputScope="FULL",
    )


def retrieve_from_kb(question: str, role: str) -> dict[str, Any]:
    vector_config: dict[str, Any] = {
        "numberOfResults": MAX_RESULTS,
        "filter": {
            "in": {"key": "accessLevel", "value": search_levels(role)}
        },
    }
    return bedrock_agent.retrieve(
        knowledgeBaseId=os.environ["KNOWLEDGE_BASE_ID"],
        retrievalQuery={"text": question},
        retrievalConfiguration={"vectorSearchConfiguration": vector_config},
    )


def get_retrieval_results(result: Mapping[str, Any]) -> list[dict[str, Any]]:
    return [
        item for item in (result.get("retrievalResults") or [])
        if isinstance(item, Mapping)
    ]


def citations_from_retrieval(result: Mapping[str, Any]) -> list[dict[str, Any]]:
    citations: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    for item in get_retrieval_results(result):
        location = item.get("location") or {}
        s3_location = location.get("s3Location") or {}
        content = item.get("content") or {}
        uri = str(s3_location.get("uri") or "")
        excerpt = str(content.get("text") or "").strip()
        key = (uri, excerpt)
        if key in seen:
            continue
        seen.add(key)
        citations.append({
            "sourceUri": uri or "(参照元URIを取得できませんでした)",
            "excerpt": excerpt[:600],
            "score": item.get("score"),
        })
    return citations


def source_count(citations: list[dict[str, Any]]) -> int:
    return len({item["sourceUri"] for item in citations if item.get("sourceUri")})


def is_insufficient_answer(answer: str) -> bool:
    """Detect clear statements that the retrieved materials do not contain an answer."""
    if not isinstance(answer, str) or not answer.strip():
        return True

    normalized = re.sub(r"\s+", "", answer)
    patterns = (
        r"資料から確認できません",
        r"資料では確認できません",
        r"資料に.{0,80}(?:記載されていません|記載がありません)",
        r"資料.{0,100}(?:情報|内容).{0,40}(?:含まれていません|ありません|見つかりません)",
        r"提供された資料.{0,120}(?:含まれていません|ありません|確認できません|見つかりません)",
        r"(?:該当する|関連する)情報が(?:ありません|見つかりません)",
    )
    return any(re.search(pattern, normalized) for pattern in patterns)


def generate_answer(question: str, retrieval_result: Mapping[str, Any]) -> str:
    """Generate an answer from retrieved knowledge without displaying source details."""
    model_arn = os.environ["BEDROCK_MODEL_ARN"]

    chunks: list[str] = []
    used_chars = 0

    # Knowledge Basesから取得した資料本文だけをAIに渡す
    for item in get_retrieval_results(retrieval_result):
        content = item.get("content") or {}
        text = str(content.get("text") or "").strip()

        if not text:
            continue

        remaining = MAX_CONTEXT_CHARS - used_chars

        if remaining <= 0:
            break

        text = text[:remaining]
        chunks.append(text)
        used_chars += len(text)

    if not chunks:
        return ""

    prompt = (
        "あなたは学校案内資料に基づいて回答する日本語アシスタントです。\n"
        "以下の資料抜粋だけを根拠に、質問へ簡潔かつ分かりやすく回答してください。\n"
        "資料にない内容は推測せず、『資料から確認できませんでした』と答えてください。\n"
        "回答本文には、資料番号、出典番号、資料名、ファイル名、URI、"
        "検索結果の一覧、参考資料の一覧を記載しないでください。\n"
        "回答の最後にも参考資料や出典の一覧を追加しないでください。\n"
        "資料の内容を踏まえ、質問に対する回答だけを自然な文章で作成してください。\n\n"
        "<資料抜粋>\n"
        + "\n\n".join(chunks)
        + "\n</資料抜粋>\n\n"
        f"<質問>\n{question}\n</質問>\n\n"
        "回答："
    )

    result = bedrock_runtime.converse(
        modelId=model_arn,
        messages=[
            {
                "role": "user",
                "content": [{"text": prompt}],
            }
        ],
        inferenceConfig={
            "maxTokens": 700,
            "temperature": 0.1,
        },
    )

    content_blocks = (
        ((result.get("output") or {}).get("message") or {}).get("content") or []
    )

    return "\n".join(
        str(block.get("text", ""))
        for block in content_blocks
        if isinstance(block, Mapping) and block.get("text")
    ).strip()


def _transact_put(items: list[tuple[str, dict[str, Any]]]) -> None:
    serializer = TypeSerializer()
    transact_items = [
        {
            "Put": {
                "TableName": table_name,
                "Item": {key: serializer.serialize(value) for key, value in item.items()},
            }
        }
        for table_name, item in items
    ]

    if transact_items:
        first_put = transact_items[0]["Put"]
        first_key = first_put["Item"].get("Question ID")
        logger.info(
            "DynamoDB request diagnostic; table=%s attribute=Question ID "
            "preparedValueType=%s dynamoType=%s",
            first_put["TableName"],
            type(first_key).__name__,
            next(iter(first_key), "missing") if isinstance(first_key, dict) else "not-a-map",
        )

    dynamodb_client.transact_write_items(TransactItems=transact_items)


def persist_error(error_code: str, user_id: str, question_id: str | None = None) -> None:
    item: dict[str, Any] = {
        "Error ID": f"ERR#{uuid.uuid4()}",
        "user_id": user_id,
        "errorCode": error_code,
        "createdAt": int(time.time()),
    }
    if question_id:
        item["Question ID"] = question_id
    dynamodb.Table(TABLE_NAMES["error"]).put_item(Item=item)


def persist_unanswered(
    user_id: str,
    role: str,
    question_id: str,
    record_id: str,
    question: str,
    now: int,
    reason_code: str,
    reason_title: str,
    reason: str,
    suggestion: str,
) -> None:
    _transact_put([
        (TABLE_NAMES["unanswered"], {
            "Question ID": question_id,
            "user_id": user_id,
            "historySortKey": f"{now:010d}#{question_id}",
            "role": role,
            "question": question,
            "createdAt": now,
            "reasonCode": reason_code,
            "reasonTitle": reason_title,
            "reason": reason,
            "suggestion": suggestion,
        }),
        (TABLE_NAMES["usage"], {
            "record_id": record_id,
            "user_id": user_id,
            "Question ID": question_id,
            "result": "UNANSWERED",
            "createdAt": now,
        }),
    ])


def persist_success(
    user_id: str,
    role: str,
    question_id: str,
    answer_id: str,
    record_id: str,
    conversation_id: str | None,
    question: str,
    answer: str,
    citations_count: int,
    now: int,
) -> None:
    _transact_put([
        (TABLE_NAMES["question"], {
            "Question ID": question_id,
            "user_id": user_id,
            "historySortKey": f"{now:010d}#{question_id}",
            "answerId": answer_id,
            "role": role,
            "conversationId": conversation_id,
            "question": question,
            "createdAt": now,
            "result": "SUCCESS",
        }),
        (TABLE_NAMES["answer"], {
            "Answer ID": answer_id,
            "Question ID": question_id,
            "user_id": user_id,
            "answer": answer,
            "sourceCount": citations_count,
            "createdAt": now,
        }),
        (TABLE_NAMES["usage"], {
            "record_id": record_id,
            "user_id": user_id,
            "Question ID": question_id,
            "createdAt": now,
            "result": "SUCCESS",
        }),
    ])


def lambda_handler(event: dict[str, Any], context: Any) -> dict[str, Any]:
    request_id = getattr(context, "aws_request_id", "-")
    method = event.get("httpMethod")

    if isinstance(method, str) and method.upper() == "OPTIONS":
        if request_origin(event) is None:
            return response_with_cors(event, 403, {"error": "ORIGIN_NOT_ALLOWED"})
        return response_with_cors(event, 200, {})

    if isinstance(method, str) and method.upper() != "POST":
        return response_with_cors(event, 405, {"error": "METHOD_NOT_ALLOWED", "message": "このメソッドは利用できません。"})

    try:
        claims = authenticate_user(event)
    except (Unauthorized, Forbidden, AuthUnavailable) as exc:
        status, code, message = auth_error(exc)
        return response_with_cors(event, status, {"error": {"code": code, "message": message}})

    body = read_body(event)
    if body is None:
        return response_with_cors(event, 400, {"error": "INVALID_REQUEST", "message": "リクエスト形式を確認してください。"})

    question = body.get("question")
    if not isinstance(question, str) or not question.strip():
        return response_with_cors(event, 400, {"error": "INVALID_QUESTION", "message": "質問を入力してください。"})
    question = question.strip()
    if len(question) > MAX_QUESTION_LENGTH:
        return response_with_cors(event, 400, {"error": "QUESTION_TOO_LONG", "message": "質問は1,000文字以内で入力してください。"})

    user_id = claims["sub"]
    role = access_level_for_roles(claims["roles"])
    question_id = f"Q#{uuid.uuid4()}"
    answer_id = f"A#{uuid.uuid4()}"
    record_id = f"U#{uuid.uuid4()}"
    now = int(time.time())

    try:
        user = dynamodb.Table(TABLE_NAMES["user"]).get_item(
            Key={"user_id": user_id}
        ).get("Item")
    except ClientError as exc:
        logger.error(
            "DynamoDB GetItem failed; awsErrorCode=%s requestId=%s",
            exc.response.get("Error", {}).get("Code", "Unknown"), request_id,
        )
        return response_with_cors(event, 503, {"error": "USER_LOOKUP_FAILED", "message": "利用者情報を確認できませんでした。"})
    except Exception as exc:
        logger.error("DynamoDB user lookup failed; exceptionType=%s requestId=%s", type(exc).__name__, request_id)
        return response_with_cors(event, 503, {"error": "USER_LOOKUP_FAILED", "message": "利用者情報を確認できませんでした。"})
    if not user or user.get("accountStatus", "ACTIVE") != "ACTIVE":
        return response_with_cors(event, 403, {"error": "ACCOUNT_UNAVAILABLE", "message": "このアカウントは利用できません。"})

    # Lambda's pre-check applies only to the user's question, before sending it to Bedrock.
    if any(pattern.search(question) for pattern in PII_PATTERNS):
        logger.info("LUMIA_INPUT_PII_BLOCK requestId=%s", request_id)
        return response_with_cors(event, 400, {
            "error": "PERSONAL_INFORMATION_DETECTED",
            "message": "個人情報を含む質問は利用できません。個人情報を入力せず、学校に関する質問を入力してください。",
        })

    try:
        input_guardrail = apply_guardrail(question, "INPUT")
    except ClientError as exc:
        logger.error(
            "Guardrail INPUT failed; awsErrorCode=%s requestId=%s",
            exc.response.get("Error", {}).get("Code", "Unknown"), request_id,
        )
        return response_with_cors(event, 503, {"error": "GUARDRAIL_UNAVAILABLE", "message": "安全確認を実行できませんでした。"})
    except (BotoCoreError, KeyError) as exc:
        logger.error("Guardrail INPUT failed; exceptionType=%s requestId=%s", type(exc).__name__, request_id)
        return response_with_cors(event, 503, {"error": "GUARDRAIL_UNAVAILABLE", "message": "安全確認を実行できませんでした。"})

    log_guardrail_result("INPUT", input_guardrail, request_id)
    if input_guardrail.get("action") == "GUARDRAIL_INTERVENED":
        logger.info("LUMIA_GUARDRAIL_INPUT_BLOCK requestId=%s", request_id)
        # Do not save the blocked question or any detected sensitive content.
        return response_with_cors(event, 400, {
            "error": "GUARDRAIL_INPUT_BLOCKED",
            "message": "この質問には、安全上お答えできない内容が含まれています。学校に関する質問を入力してください。",
        })

    try:
        retrieval_result = retrieve_from_kb(question, role)
        results = get_retrieval_results(retrieval_result)
        answer = generate_answer(question, retrieval_result) if results else ""
    except ClientError as exc:
        error = exc.response.get("Error", {})
        metadata = exc.response.get("ResponseMetadata", {})
        operation = "Retrieve" if "retrieval_result" not in locals() else "Converse"
        logger.error(
            "Bedrock call failed; operation=%s awsErrorCode=%s httpStatus=%s awsRequestId=%s message=%s lambdaRequestId=%s",
            operation, error.get("Code", "Unknown"), metadata.get("HTTPStatusCode", "-"),
            metadata.get("RequestId", "-"), error.get("Message", ""), request_id,
        )
        try:
            persist_error("KNOWLEDGE_BASE_OR_CONFIG_ERROR" if operation == "Retrieve" else "AI_PROCESSING_ERROR", user_id, question_id)
        except Exception:
            logger.error("Failed to persist AI error; requestId=%s", request_id)
        return response_with_cors(event, 503, {"error": "AI_UNAVAILABLE", "message": "現在、回答を取得できませんでした。"})
    except (BotoCoreError, KeyError) as exc:
        logger.error("Bedrock setup/request failed; exceptionType=%s requestId=%s", type(exc).__name__, request_id)
        return response_with_cors(event, 503, {"error": "AI_UNAVAILABLE", "message": "現在、回答を取得できませんでした。"})
    except Exception as exc:
        logger.error("Unexpected AI processing failure; exceptionType=%s requestId=%s", type(exc).__name__, request_id)
        return response_with_cors(event, 503, {"error": "AI_UNAVAILABLE", "message": "現在、回答を取得できませんでした。"})

    citations = citations_from_retrieval(retrieval_result)
    count = source_count(citations)
    if count == 0 or is_insufficient_answer(answer):
        answer = "資料から確認できる情報が見つかりませんでした。"
        reason_code = "INSUFFICIENT_INFORMATION"
        reason_title = "資料に情報が見つかりません"
        reason = "参照資料から質問に関する情報を確認できなかったため、回答できませんでした。"
        suggestion = "知りたい対象や条件（学科・資格名・時期など）を加えて質問し直してください。"

        unanswered_payload = {
            "answer": answer,
            "sourceCount": 0,
            "citations": citations,
            "reasonCode": reason_code,
            "reasonTitle": reason_title,
            "reason": reason,
            "suggestion": suggestion,
        }
        try:
            persist_unanswered(
                user_id, role, question_id, record_id, question, now,
                reason_code, reason_title, reason, suggestion,
            )
        except ClientError as exc:
            logger.error("DynamoDB unanswered save failed; awsErrorCode=%s requestId=%s", exc.response.get("Error", {}).get("Code", "Unknown"), request_id)
            return response_with_cors(event, 503, {"error": "STORAGE_UNAVAILABLE", "message": "質問結果を保存できませんでした。"})
        except Exception as exc:
            logger.error("DynamoDB unanswered save failed; exceptionType=%s requestId=%s", type(exc).__name__, request_id)
            return response_with_cors(event, 503, {"error": "STORAGE_UNAVAILABLE", "message": "質問結果を保存できませんでした。"})
        return response_with_cors(event, 200, {**unanswered_payload, "questionId": question_id})

    # Output guardrail receives only the generated answer, not retrieved PDF chunks.
    try:
        output_guardrail = apply_guardrail(answer, "OUTPUT")
    except ClientError as exc:
        logger.error("Guardrail OUTPUT failed; awsErrorCode=%s requestId=%s", exc.response.get("Error", {}).get("Code", "Unknown"), request_id)
        return response_with_cors(event, 503, {"error": "GUARDRAIL_UNAVAILABLE", "message": "回答の安全確認を実行できませんでした。"})
    except (BotoCoreError, KeyError) as exc:
        logger.error("Guardrail OUTPUT failed; exceptionType=%s requestId=%s", type(exc).__name__, request_id)
        return response_with_cors(event, 503, {"error": "GUARDRAIL_UNAVAILABLE", "message": "回答の安全確認を実行できませんでした。"})

    log_guardrail_result("OUTPUT", output_guardrail, request_id)
    if output_guardrail.get("action") == "GUARDRAIL_INTERVENED":
        logger.info("LUMIA_GUARDRAIL_OUTPUT_BLOCK requestId=%s", request_id)
        # Do not persist a response that Guardrails blocked.
        return response_with_cors(event, 200, {
            "answer": "申し訳ありません。この質問には回答できません。学校に関する別の質問を入力してください。",
            "sourceCount": count,
            "citations": citations,
        })

    conversation_id = body.get("conversationId")
    if not isinstance(conversation_id, str) or not conversation_id.strip():
        conversation_id = None

    try:
        persist_success(user_id, role, question_id, answer_id, record_id, conversation_id, question, answer, count, now)
    except ClientError as exc:
        error = exc.response.get("Error", {})
        reasons = exc.response.get("CancellationReasons", [])
        safe_reasons = [
            {"Code": reason.get("Code"), "Message": reason.get("Message")}
            for reason in reasons
        ]
        logger.error(
            "DynamoDB save failed; awsErrorCode=%s awsErrorMessage=%s "
            "cancellationReasons=%s requestId=%s",
            error.get("Code", "Unknown"),
            error.get("Message", ""),
            json.dumps(safe_reasons, ensure_ascii=False),
            request_id,
        )
        try:
            persist_error("DYNAMODB_WRITE_ERROR", user_id, question_id)
        except Exception:
            logger.error("Failed to persist DynamoDB error record; requestId=%s", request_id)
        return response_with_cors(event, 503, {"error": "STORAGE_UNAVAILABLE", "message": "回答を保存できませんでした。"})
    except Exception as exc:
        logger.error("DynamoDB save failed; exceptionType=%s requestId=%s", type(exc).__name__, request_id)
        return response_with_cors(event, 503, {"error": "STORAGE_UNAVAILABLE", "message": "回答を保存できませんでした。"})

    return response_with_cors(event, 200, {
        "questionId": question_id,
        "answerId": answer_id,
        "conversationId": conversation_id,
        "answer": answer,
        "sourceCount": count,
        "citations": citations,
    })