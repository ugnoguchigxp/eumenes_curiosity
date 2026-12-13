# /// script
# requires-python = ">=3.12, <3.13"
# dependencies = [
#   "sentence-transformers==5.1.2", "transformers==4.57.6", "torch==2.9.1",
#   "sentencepiece==0.2.1", "protobuf==6.33.5",
# ]
# ///
"""Encode a single JSON batch with a local Ruri snapshot, without a server."""
import json
import sys
from pathlib import Path

from sentence_transformers import SentenceTransformer

model = SentenceTransformer(
    str(Path(sys.argv[1]).resolve(strict=True)), device="cpu", local_files_only=True
)
vectors = model.encode(json.load(sys.stdin), normalize_embeddings=True)
json.dump(vectors.tolist(), sys.stdout, allow_nan=False)
