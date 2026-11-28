class EngineError(Exception):
    """Failure reported to the caller as an EngineError JSON document."""

    exit_code = 1

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


class BadInputError(EngineError):
    """The input cannot be analysed (exit code 2)."""

    exit_code = 2
