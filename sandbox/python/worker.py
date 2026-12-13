"""Run one structured request inside an ephemeral Docker container."""
import contextlib
import io
import json
import sys


class LimitedOutput(io.StringIO):
    def write(self, value):
        if self.tell() + len(value) > 4_096:
            raise ValueError("Python text output exceeded the limit.")
        return super().write(value)


def main():
    request = json.load(sys.stdin)
    output = LimitedOutput()
    scope = {"data": request.get("input")}
    try:
        with contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
            exec(compile(request["code"], "<analysis>", "exec"), scope)
        response = json.dumps(
            {"ok": True, "result": scope.get("result"), "stdout": output.getvalue()},
            allow_nan=False,
        )
        if len(response.encode("utf-8")) > 16_000:
            raise ValueError("Python structured output exceeded the limit.")
    except Exception as error:
        response = json.dumps({"ok": False, "error": f"{type(error).__name__}: {str(error)[:500]}"})
    print(response)


if __name__ == "__main__":
    main()
