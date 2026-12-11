import os
import unittest
from unittest.mock import patch

import lambda_function_evidence_verified as lf


def make_retrieval_result():
    return {
        "retrievalResults": [
            {
                "location": {
                    "s3Location": {
                        "uri": "s3://test-bucket/admission.pdf"
                    }
                },
                "content": {
                    "text": "入学願書は学校の窓口で配布しています。"
                },
                "score": 0.95,
            },
            {
                "location": {
                    "s3Location": {
                        "uri": "s3://test-bucket/deadline.pdf"
                    }
                },
                "content": {
                    "text": "提出期限は令和8年1月15日です。"
                },
                "score": 0.90,
            },
        ]
    }


def converse_response(text):
    return {
        "output": {
            "message": {
                "content": [{"text": text}]
            }
        },
        "stopReason": "end_turn",
    }


class EvidenceVerificationTests(unittest.TestCase):

    def setUp(self):
        self.retrieval = make_retrieval_result()

    # 1. 正しい引用を受け入れる
    def test_valid_evidence(self):
        assessment = {
            "answerable": True,
            "evidence": [
                {
                    "source_index": 0,
                    "quote": "入学願書は学校の窓口で配布しています。"
                }
            ],
        }

        with patch.object(
            lf.bedrock_runtime,
            "converse",
            return_value=converse_response(
                __import__("json").dumps(assessment, ensure_ascii=False)
            ),
        ), patch.dict(os.environ, {"BEDROCK_MODEL_ARN": "test-model"}):

            result = lf.assess_answerability(
                "入学願書はどこで配布していますか？",
                self.retrieval,
            )

        self.assertEqual(len(result), 1)
        self.assertEqual(result[0]["source_index"], 0)
        print("PASS: 正しい引用を受け入れる")

    # 2. 存在しない引用を拒否する
    def test_invalid_quote_rejected(self):
        assessment = {
            "answerable": True,
            "evidence": [
                {
                    "source_index": 0,
                    "quote": "入学願書はオンラインで配布しています。"
                }
            ],
        }

        with patch.object(
            lf.bedrock_runtime,
            "converse",
            return_value=converse_response(
                __import__("json").dumps(assessment, ensure_ascii=False)
            ),
        ), patch.dict(os.environ, {"BEDROCK_MODEL_ARN": "test-model"}):

            with self.assertRaises(ValueError):
                lf.assess_answerability(
                    "入学願書はどこで配布していますか？",
                    self.retrieval,
                )

        print("PASS: 存在しない引用を拒否する")

    # 3. AIに渡していない資料からの引用を拒否する
    def test_hidden_chunk_rejected(self):
        assessment = {
            "answerable": True,
            "evidence": [
                {
                    "source_index": 1,
                    "quote": "提出期限は令和8年1月15日です。"
                }
            ],
        }

        with patch.object(lf, "MAX_CONTEXT_CHARS", 20), \
             patch.object(
                 lf.bedrock_runtime,
                 "converse",
                 return_value=converse_response(
                     __import__("json").dumps(assessment, ensure_ascii=False)
                 ),
             ), patch.dict(os.environ, {"BEDROCK_MODEL_ARN": "test-model"}):

            with self.assertRaises(ValueError):
                lf.assess_answerability(
                    "提出期限はいつですか？",
                    {
                        "retrievalResults": [
                            {
                                "content": {"text": "A" * 30}
                            },
                            self.retrieval["retrievalResults"][1],
                        ]
                    },
                )

        print("PASS: AIに渡していない資料の引用を拒否する")

    # 4. 回答不能の場合は空配列を返す
    def test_unanswerable(self):
        assessment = {
            "answerable": False,
            "evidence": [],
        }

        with patch.object(
            lf.bedrock_runtime,
            "converse",
            return_value=converse_response(
                __import__("json").dumps(assessment, ensure_ascii=False)
            ),
        ), patch.dict(os.environ, {"BEDROCK_MODEL_ARN": "test-model"}):

            result = lf.assess_answerability(
                "入学試験の合格点を教えて",
                self.retrieval,
            )

        self.assertEqual(result, [])
        print("PASS: 回答不能の場合は空配列")

    # 5. 検証済み資料だけを出典にする
    def test_citations_only_verified_sources(self):
        evidence = [
            {
                "source_index": 1,
                "quote": "提出期限は令和8年1月15日です。"
            }
        ]

        citations = lf.citations_from_evidence(
            self.retrieval,
            evidence,
        )

        self.assertEqual(len(citations), 1)
        self.assertEqual(
            citations[0]["sourceUri"],
            "s3://test-bucket/deadline.pdf",
        )
        self.assertNotEqual(
            citations[0]["sourceUri"],
            "s3://test-bucket/admission.pdf",
        )

        print("PASS: 検証済み資料だけを出典にする")

    # 6. 最終回答には検証済み根拠だけを渡す
    def test_answer_uses_verified_evidence_only(self):
        evidence = [
            {
                "source_index": 0,
                "quote": "入学願書は学校の窓口で配布しています。"
            }
        ]

        with patch.object(
            lf.bedrock_runtime,
            "converse",
            return_value=converse_response("学校の窓口で配布しています。"),
        ) as mock_converse, \
             patch.dict(os.environ, {"BEDROCK_MODEL_ARN": "test-model"}):

            result = lf.generate_answer(
                "入学願書はどこで配布していますか？",
                evidence,
            )

        prompt = mock_converse.call_args.kwargs["messages"][0]["content"][0]["text"]

        self.assertIn(evidence[0]["quote"], prompt)
        self.assertNotIn("提出期限は令和8年1月15日です。", prompt)
        self.assertEqual(result, "学校の窓口で配布しています。")

        print("PASS: 最終回答は検証済み根拠だけを使用する")


if __name__ == "__main__":
    print("\n===== LumiA 根拠検証テスト =====\n")
    unittest.main(verbosity=2)
