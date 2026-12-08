"""redact: strip secret-looking tokens from text before it is stored or re-injected."""
from __future__ import annotations

import re

_SECRET = re.compile(
    r'(?i)((token|key|secret|passw(or)?d|authorization|bearer)[=: ]+(?:bearer\s+|basic\s+)?)\S+'
    r'|sk-\S+|gh[pousr]_\w+|AKIA[0-9A-Z]{12,}|(://[^/@\s]+:)[^@\s]+@')


def redact(text: str) -> str:
    return _SECRET.sub(lambda m: (m.group(1) or m.group(4) or '') + '[redacted]' + ('@' if m.group(4) else ''), text)


def redact_row(row: dict) -> dict:
    return {k: redact(v) if isinstance(v, str) else v for k, v in row.items()}
