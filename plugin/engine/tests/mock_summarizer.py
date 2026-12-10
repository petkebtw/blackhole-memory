#!/usr/bin/env python3
"""Stand-in summarizer for tests (BH_SUMMARIZER_CMD): prompt on stdin, JSON on stdout, one counter line per call."""
import hashlib, json, os, sys
prompt = sys.stdin.read()
with open(os.environ['MOCK_COUNT'], 'a') as f:
    f.write('1\n')
print(json.dumps({'title': 'Mock ' + hashlib.sha1(prompt.encode()).hexdigest()[:6], 'summary': 'mock summary', 'topics': ['Testing']}))
