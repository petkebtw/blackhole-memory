#!/usr/bin/env python3
"""Embedding helper for brain_sync. Runs inside the brain-sync venv (fastembed + onnxruntime, no API calls).

stdin:  JSON list of texts.  stdout: JSON list of 384-number vectors (unit length), same order.
The model (BAAI/bge-small-en-v1.5, about 130 MB) downloads once into the cache directory, then runs offline.
"""
import json
import os
import sys

from fastembed import TextEmbedding

cache = os.environ.get('BRAIN_EMBED_CACHE')
model = TextEmbedding(model_name='BAAI/bge-small-en-v1.5', **({'cache_dir': cache} if cache else {}))
texts = json.load(sys.stdin)
json.dump([[round(float(x), 5) for x in v] for v in model.embed(texts)], sys.stdout)
