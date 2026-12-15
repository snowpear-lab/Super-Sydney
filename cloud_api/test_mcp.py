import os
import json
import asyncio
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

import main


class McpEndpointTests(unittest.TestCase):
    def setUp(self):
        self.previous_token = main.MCP_TOKEN
        self.previous_inline_wait = main.MCP_INLINE_WAIT_SECONDS
        main.MCP_TOKEN = "test-mcp-token"
        main.MCP_INLINE_WAIT_SECONDS = 0
        main.MCP_SESSIONS.clear()
        self.client = TestClient(main.app)
        self.headers = {"Authorization": "Bearer test-mcp-token"}

    def tearDown(self):
        main.MCP_TOKEN = self.previous_token
        main.MCP_INLINE_WAIT_SECONDS = self.previous_inline_wait
        for task in list(main.MCP_BACKGROUND_TASKS.values()):
            task.cancel()
        main.MCP_BACKGROUND_TASKS.clear()

    def test_requires_mcp_bearer_token(self):
        response = self.client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "ping"})
        self.assertEqual(response.status_code, 401)

    def test_initialize_and_list_tools(self):
        initialized = self.client.post(
            "/mcp",
            headers=self.headers,
            json={"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-03-26"}},
        )
        self.assertEqual(initialized.status_code, 200)
        self.assertEqual(initialized.json()["result"]["protocolVersion"], "2025-03-26")
        self.assertEqual(initialized.headers["mcp-protocol-version"], "2025-03-26")
        session_headers = {
            **self.headers,
            "Mcp-Session-Id": initialized.headers["mcp-session-id"],
        }

        listed = self.client.post(
            "/mcp",
            headers=session_headers,
            json={"jsonrpc": "2.0", "id": 2, "method": "tools/list"},
        )
        self.assertEqual(
            [tool["name"] for tool in listed.json()["result"]["tools"]],
            ["sydney_wechat_draft", "sydney_xhs_draft", "sydney_video_script", "sydney_task_status"],
        )
        self.assertEqual(listed.headers["mcp-protocol-version"], "2025-03-26")

    def test_tool_call_creates_background_task_without_returning_credentials(self):
        initialized = self.client.post(
            "/mcp",
            headers=self.headers,
            json={"jsonrpc": "2.0", "id": 1, "method": "initialize"},
        )
        session_headers = {
            **self.headers,
            "Mcp-Session-Id": initialized.headers["mcp-session-id"],
        }
        async def hold_generation(*_args):
            await asyncio.sleep(3600)

        with patch("main.execute_mcp_tool", side_effect=hold_generation):
            response = self.client.post(
                "/mcp",
                headers=session_headers,
                json={
                    "jsonrpc": "2.0",
                    "id": 3,
                    "method": "tools/call",
                    "params": {"name": "sydney_wechat_draft", "arguments": {"topic": "日常饮食"}},
                },
            )

        self.assertEqual(response.status_code, 200)
        task = json.loads(response.json()["result"]["content"][0]["text"])
        self.assertIn(task["status"], {"queued", "running"})
        self.assertEqual(len(task["task_id"]), 36)

    def test_tool_call_returns_completed_draft_in_one_call(self):
        initialized = self.client.post(
            "/mcp",
            headers=self.headers,
            json={"jsonrpc": "2.0", "id": 1, "method": "initialize"},
        )
        session_headers = {
            **self.headers,
            "Mcp-Session-Id": initialized.headers["mcp-session-id"],
        }
        with patch("main.execute_mcp_tool", return_value="# 直接返回的草稿"):
            response = self.client.post(
                "/mcp",
                headers=session_headers,
                json={
                    "jsonrpc": "2.0",
                    "id": 4,
                    "method": "tools/call",
                    "params": {"name": "sydney_xhs_draft", "arguments": {"topic": "春季饮食"}},
                },
            )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["result"]["content"][0]["text"], "# 直接返回的草稿")
        self.assertFalse(response.json()["result"]["isError"])

    def test_task_status_returns_completed_text(self):
        task_id, _ = main.create_mcp_task("sydney_wechat_draft", {"topic": "日常饮食"})
        main.update_mcp_task(task_id, "completed", result_text="# 文章草稿")
        initialized = self.client.post(
            "/mcp",
            headers=self.headers,
            json={"jsonrpc": "2.0", "id": 1, "method": "initialize"},
        )
        session_headers = {
            **self.headers,
            "Mcp-Session-Id": initialized.headers["mcp-session-id"],
        }
        response = self.client.post(
            "/mcp",
            headers=session_headers,
            json={
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": {"name": "sydney_task_status", "arguments": {"task_id": task_id}},
            },
        )
        self.assertEqual(response.json()["result"]["content"][0]["text"], "# 文章草稿")

    def test_invalid_tool_arguments_do_not_call_model(self):
        initialized = self.client.post(
            "/mcp",
            headers=self.headers,
            json={"jsonrpc": "2.0", "id": 1, "method": "initialize"},
        )
        session_headers = {
            **self.headers,
            "Mcp-Session-Id": initialized.headers["mcp-session-id"],
        }
        with patch("main._request_chat_completion") as request_model:
            response = self.client.post(
                "/mcp",
                headers=session_headers,
                json={
                    "jsonrpc": "2.0",
                    "id": 4,
                    "method": "tools/call",
                    "params": {"name": "sydney_video_script", "arguments": {"topic": "x", "unknown": "value"}},
                },
            )

        self.assertTrue(response.json()["result"]["isError"])
        request_model.assert_not_called()

    def test_rejects_requests_without_a_valid_session(self):
        response = self.client.post(
            "/mcp",
            headers=self.headers,
            json={"jsonrpc": "2.0", "id": 2, "method": "tools/list"},
        )
        self.assertEqual(response.status_code, 400)

    def test_accepts_initialized_notification_with_session(self):
        initialized = self.client.post(
            "/mcp",
            headers=self.headers,
            json={"jsonrpc": "2.0", "id": 1, "method": "initialize"},
        )
        session_headers = {
            **self.headers,
            "Mcp-Session-Id": initialized.headers["mcp-session-id"],
        }
        response = self.client.post(
            "/mcp",
            headers=session_headers,
            json={"jsonrpc": "2.0", "method": "notifications/initialized"},
        )
        self.assertEqual(response.status_code, 202)

    def test_deletes_mcp_session(self):
        initialized = self.client.post(
            "/mcp",
            headers=self.headers,
            json={"jsonrpc": "2.0", "id": 1, "method": "initialize"},
        )
        session_headers = {
            **self.headers,
            "Mcp-Session-Id": initialized.headers["mcp-session-id"],
        }
        closed = self.client.delete("/mcp", headers=session_headers)
        self.assertEqual(closed.status_code, 202)
        listed = self.client.post(
            "/mcp",
            headers=session_headers,
            json={"jsonrpc": "2.0", "id": 2, "method": "tools/list"},
        )
        self.assertEqual(listed.status_code, 400)

    def test_rejects_unlisted_origins(self):
        response = self.client.post(
            "/mcp",
            headers={**self.headers, "Origin": "https://untrusted.example"},
            json={"jsonrpc": "2.0", "id": 5, "method": "ping"},
        )
        self.assertEqual(response.status_code, 403)


if __name__ == "__main__":
    unittest.main()
