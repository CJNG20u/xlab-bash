#!/usr/bin/env python3
"""Forward allowlisted hook metadata to the instance, without forwarding hook output."""
import json
import os
import sys
import urllib.error
import urllib.request


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def main():
    url = os.environ.get("XLAB_EVENT_URL", "")
    token = os.environ.get("XLAB_EVENT_TOKEN")
    if not url.startswith("https://") or not token:
        return
    event = json.loads(sys.stdin.buffer.read(1024 * 1024))
    name = event.get("hook_event_name")
    if name not in {"Stop", "StopFailure", "PermissionRequest", "Notification", "AfterAgent"}:
        return
    payload = {"event": name}
    subtype = event.get("notification_type")
    if subtype in {"permission_prompt", "ToolPermission"}:
        payload["subtype"] = subtype
    request = urllib.request.Request(url, json.dumps(payload).encode(), {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
    })
    with urllib.request.build_opener(NoRedirect()).open(request, timeout=3):
        pass


if __name__ == "__main__":
    try:
        main()
    except (ValueError, TypeError, AttributeError, OSError, urllib.error.URLError):
        pass
    finally:
        if sys.argv[1:] == ["--gemini"]:
            print("{}")
