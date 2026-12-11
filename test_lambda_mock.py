import json
from unittest.mock import patch
import lambda_function as lf

event = {
    "httpMethod": "POST",
    "headers": {},
    "body": json.dumps({"question": "入学願書について教えて"}),
}

claims = {
    "sub": "test-user",
    "roles": ["students"],
}

retrieval_result = {
    "retrievalResults": [
        {
            "location": {
                "s3Location": {
                    "uri": "s3://test-bucket/test.pdf"
                }
            },
            "content": {
                "text": "入学願書は学校の窓口で配布しています。"
            },
            "score": 0.9,
        }
    ]
}

normal_answer = "入学願書は学校の窓口で配布しています。"


def run_test(test_name, answer, guardrail_actions):
    with patch.object(lf, "authenticate_user", return_value=claims), \
         patch.object(lf.dynamodb, "Table") as mock_table, \
         patch.object(
             lf,
             "apply_guardrail",
             side_effect=[{"action": action} for action in guardrail_actions],
         ), \
         patch.object(lf, "retrieve_from_kb", return_value=retrieval_result), \
         patch.object(lf, "generate_answer", return_value=answer), \
         patch.object(lf, "persist_unanswered") as mock_unanswered, \
         patch.object(lf, "persist_success") as mock_success:

        mock_table.return_value.get_item.return_value = {
            "Item": {"accountStatus": "ACTIVE"}
        }

        result = lf.lambda_handler(event, None)
        payload = json.loads(result["body"])

        print(f"\n--- {test_name} ---")
        print("HTTP status:", result["statusCode"])
        print("reasonCode:", payload.get("reasonCode"))
        print("answer:", payload.get("answer"))
        print("persist_unanswered:", mock_unanswered.called)
        print("persist_success:", mock_success.called)

        return result, payload, mock_unanswered, mock_success


# 1. 通常回答テスト
result, payload, unanswered, success = run_test(
    "通常回答",
    normal_answer,
    ["NONE", "NONE"],
)

assert result["statusCode"] == 200
assert payload.get("answer") == normal_answer
assert payload.get("reasonCode") is None
assert success.called
assert not unanswered.called

print("通常回答テスト: PASSED")


# 2. Guardrails拒否テスト
result, payload, unanswered, success = run_test(
    "Guardrails拒否",
    normal_answer,
    ["NONE", "GUARDRAIL_INTERVENED"],
)

assert result["statusCode"] == 200
assert payload.get("reasonCode") is None
assert "回答できません" in payload.get("answer", "")
assert not unanswered.called
assert not success.called

print("Guardrails拒否テスト: PASSED")

print("\nALL TESTS PASSED")
