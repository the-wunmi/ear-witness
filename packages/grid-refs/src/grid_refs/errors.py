class GridRefsError(Exception):
    """A failure reported to the caller as an EngineError document.

    `code` is one of the contract's EngineErrorCode values. Exit code 2 marks bad input from
    the caller, exit code 1 an internal or upstream failure.
    """

    def __init__(self, code: str, message: str, exit_code: int = 1) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.exit_code = exit_code
