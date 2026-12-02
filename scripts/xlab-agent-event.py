#!/usr/bin/env python3
"""Forward bounded hook metadata and optionally wait for a native permission decision."""
import json
import os
import sys
import time
import urllib.request
import uuid


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def main():
    url = os.environ.get("XLAB_EVENT_URL", "")
    token = os.environ.get("XLAB_EVENT_TOKEN")
    if not url.startswith("https://") or not token:
        return
    opener = urllib.request.build_opener(NoRedirect())

    def post(payload):
        request = urllib.request.Request(url, json.dumps(payload).encode(), {
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
        })
        with opener.open(request, timeout=3) as response:
            data = response.read(2048)
            return json.loads(data) if data else {}

    event = json.loads(sys.stdin.buffer.read(1024 * 1024))
    name = event.get("hook_event_name")
    if name not in {"Stop", "StopFailure", "PermissionRequest", "Notification", "AfterAgent", "Elicitation"}:
        return
    payload = {"event": name}
    interactive = False
    subtype = event.get("notification_type")
    if subtype in {"permission_prompt", "ToolPermission"}:
        payload["subtype"] = subtype
        details = event.get("details")
        if isinstance(details, dict) and isinstance(details.get("tool_name"), str):
            payload["action"] = details["tool_name"][:300]
    if name == "PermissionRequest":
        tool = event.get("tool_name")
        arguments = event.get("tool_input")
        if isinstance(tool, str):
            payload["action"] = tool[:300]
        interactive = "--interactive" in sys.argv[1:] and isinstance(tool, str) and isinstance(arguments, dict)
        if interactive:
            payload["action"] = (f"{tool}: " + json.dumps(arguments, ensure_ascii=True, separators=(", ", ": ")))[:301]
    if name == "Elicitation":
        payload["action"] = "Respond to the MCP input request in the terminal."

    if not interactive:
        post(payload)
        return
    nonce = str(uuid.uuid4())
    start = time.monotonic()
    result = post({**payload, "bridge": "request", "nonce": nonce, "sentAt": int(time.time() * 1000)})
    if not result.get("interactive"):
        return
    identity = {"id": result["id"], "nonce": nonce}
    try:
        while time.monotonic() - start < 44:
            reply = post({**identity, "bridge": "poll"})
            decision = reply.get("decision")
            if time.monotonic() - start < 44 and decision in {"approve", "reject"}:
                print(json.dumps({"hookSpecificOutput": {
                    "hookEventName": "PermissionRequest",
                    "decision": {"behavior": "allow" if decision == "approve" else "deny"},
                }}))
                return
            time.sleep(1)
    finally:
        try:
            post({**identity, "bridge": "close"})
        except (OSError, ValueError):
            pass


if __name__ == "__main__":
    try:
        main()
    except (ValueError, TypeError, KeyError, AttributeError, OSError):
        pass
    finally:
        if "--gemini" in sys.argv[1:]:
            print("{}")
