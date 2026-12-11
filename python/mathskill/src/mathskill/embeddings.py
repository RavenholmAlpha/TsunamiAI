"""Multi-tier embedding adapter with in-process model caching and strict privacy boundaries.

Supported providers:
1. local_onnx: lightweight offline ONNX Runtime / FastEmbed encoder (no PyTorch required)
2. local_sentence_transformers: local HuggingFace / SentenceTransformers directory (supports CPU/CUDA/MPS)
3. openai_compatible: loopback Ollama/LM Studio (local_only) OR explicitly authorized remote endpoint
   with runtime API key injected from Host SecretStore (never saved in catalog).
"""

from __future__ import annotations

import json
import math
import os
from pathlib import Path
from typing import Any
from urllib import request as url_request
from urllib.parse import urlparse

from .core import MathSkillError

# In-process LRU-like model cache for the persistent Sidecar (prevents cold-reloading every 32 items!)
_MODEL_CACHE: dict[tuple[str, str, str], Any] = {}
MAX_CACHED_MODELS = 2


def clear_embedding_cache() -> None:
    """Release cached in-memory embedding model instances."""
    _MODEL_CACHE.clear()


def _resolve_model_dir(project, raw_path: str) -> Path:
    """Allow project-relative model path OR explicit existing absolute model directory under user data."""
    if not isinstance(raw_path, str) or not raw_path.strip():
        raise MathSkillError("Local embedding profile requires model_path")
    candidate = Path(raw_path)
    if candidate.is_absolute():
        resolved = candidate.resolve()
        if not resolved.is_dir():
            raise MathSkillError(f"Local embedding model directory not found: {resolved}")
        return resolved
    model_path = project.path(raw_path, must_exist=True)
    if not model_path.is_dir():
        raise MathSkillError("Local embedding model path must be a directory inside the project")
    return model_path


def _resolve_device(requested: str | None) -> str:
    dev = (requested or "auto").strip().lower()
    if dev in {"cpu", "cuda", "mps"}:
        return dev
    try:
        import torch

        if torch.cuda.is_available():
            return "cuda"
        if hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
            return "mps"
    except Exception:
        pass
    return "cpu"


def _l2_normalize(vec: list[float]) -> list[float]:
    norm = math.hypot(*vec)
    if norm == 0.0:
        raise MathSkillError("Zero embedding vector cannot be L2-normalized")
    return [x / norm for x in vec]


def _is_loopback_url(base_url: str) -> bool:
    parsed = urlparse(base_url)
    host = (parsed.hostname or "").lower()
    return parsed.scheme in {"http", "https"} and host in {"127.0.0.1", "localhost", "::1"}


def _embed_sentence_transformers(project, profile: dict, texts: list[str], *, query: bool) -> list[list[float]]:
    model_path = _resolve_model_dir(project, profile.get("model_path", ""))
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["TRANSFORMERS_OFFLINE"] = "1"
    os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
    try:
        from sentence_transformers import SentenceTransformer
    except ImportError as exc:
        raise MathSkillError(
            "Optional embeddings dependency is not installed; install mathskill[embeddings] separately and supply a local model"
        ) from exc

    device = _resolve_device(profile.get("device"))
    cache_key = ("st", str(model_path), device)
    model = _MODEL_CACHE.get(cache_key)
    if model is None:
        if len(_MODEL_CACHE) >= MAX_CACHED_MODELS:
            _MODEL_CACHE.pop(next(iter(_MODEL_CACHE)))
        try:
            model = SentenceTransformer(
                str(model_path),
                local_files_only=True,
                trust_remote_code=False,
                device=device,
            )
            _MODEL_CACHE[cache_key] = model
        except Exception as exc:
            raise MathSkillError(f"Local embedding failed without network fallback: {exc}") from exc

    prefix = profile["query_prefix" if query else "document_prefix"]
    try:
        values = model.encode(
            [prefix + text for text in texts],
            normalize_embeddings=profile["normalization"] == "l2",
            show_progress_bar=False,
        )
    except Exception as exc:
        raise MathSkillError(f"Local embedding failed without network fallback: {exc}") from exc
    return values.tolist()


def _embed_local_onnx(project, profile: dict, texts: list[str], *, query: bool) -> list[list[float]]:
    """Lightweight CPU/DirectML/CoreML ONNX embedding without PyTorch."""
    model_path = _resolve_model_dir(project, profile.get("model_path", ""))
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["TRANSFORMERS_OFFLINE"] = "1"
    try:
        import numpy as np
        import onnxruntime as ort
        from tokenizers import Tokenizer
    except ImportError as exc:
        raise MathSkillError(
            "local_onnx profile requires 'onnxruntime' and 'tokenizers' (no PyTorch needed)"
        ) from exc

    cache_key = ("onnx", str(model_path), "cpu")
    bundle = _MODEL_CACHE.get(cache_key)
    if bundle is None:
        onnx_candidates = [
            model_path / "model.onnx",
            model_path / "onnx" / "model.onnx",
            model_path / "model_quantized.onnx",
        ]
        onnx_file = next((p for p in onnx_candidates if p.is_file()), None)
        tok_file = model_path / "tokenizer.json"
        if onnx_file is None or not tok_file.is_file():
            raise MathSkillError(
                f"local_onnx model directory must contain model.onnx and tokenizer.json: {model_path}"
            )
        if len(_MODEL_CACHE) >= MAX_CACHED_MODELS:
            _MODEL_CACHE.pop(next(iter(_MODEL_CACHE)))
        session = ort.InferenceSession(str(onnx_file), providers=["CPUExecutionProvider"])
        tokenizer = Tokenizer.from_file(str(tok_file))
        tokenizer.enable_padding(pad_id=0, pad_token="[PAD]")
        tokenizer.enable_truncation(max_length=int(profile.get("max_length", 512)))
        bundle = (session, tokenizer)
        _MODEL_CACHE[cache_key] = bundle

    session, tokenizer = bundle
    prefix = profile["query_prefix" if query else "document_prefix"]
    encoded = tokenizer.encode_batch([prefix + t for t in texts])
    input_ids = np.array([e.ids for e in encoded], dtype=np.int64)
    attention_mask = np.array([e.attention_mask for e in encoded], dtype=np.int64)
    input_names = {inp.name for inp in session.get_inputs()}
    feeds: dict[str, Any] = {"input_ids": input_ids, "attention_mask": attention_mask}
    if "token_type_ids" in input_names:
        feeds["token_type_ids"] = np.array([e.type_ids for e in encoded], dtype=np.int64)

    outputs = session.run(None, feeds)
    token_emb = outputs[0]
    if token_emb.ndim == 3:
        # Mean pooling with attention mask
        mask = attention_mask[:, :, None].astype(np.float32)
        pooled = (token_emb * mask).sum(axis=1) / np.clip(mask.sum(axis=1), 1e-9, None)
    else:
        pooled = token_emb

    vectors = pooled.astype(float).tolist()
    if profile["normalization"] == "l2":
        vectors = [_l2_normalize(v) for v in vectors]
    return vectors


def _embed_openai_compatible(
    profile: dict,
    texts: list[str],
    *,
    query: bool,
    api_key: str | None = None,
    allow_remote: bool = False,
) -> list[list[float]]:
    base_url = str(profile.get("base_url", "")).strip().rstrip("/")
    if not base_url:
        raise MathSkillError("openai_compatible embedding profile requires base_url")
    if not _is_loopback_url(base_url) and not allow_remote:
        raise MathSkillError(
            "Remote embedding endpoint blocked by local_only policy; only loopback (Ollama/LM Studio) is allowed unless explicitly authorized"
        )
    endpoint = base_url if base_url.endswith("/embeddings") else f"{base_url}/embeddings"
    prefix = profile["query_prefix" if query else "document_prefix"]
    payload = json.dumps(
        {"model": profile["model"], "input": [prefix + t for t in texts]},
        ensure_ascii=False,
    ).encode("utf-8")
    headers = {"Content-Type": "application/json"}
    effective_key = api_key or os.environ.get("TSUNAMI_SCI_EMBEDDING_API_KEY")
    if effective_key:
        headers["Authorization"] = f"Bearer {effective_key}"
    req = url_request.Request(endpoint, data=payload, headers=headers, method="POST")
    try:
        with url_request.urlopen(req, timeout=60) as resp:
            body = json.loads(resp.read().decode("utf-8"))
    except Exception as exc:
        raise MathSkillError(f"OpenAI-compatible embedding request failed: {exc}") from exc

    data = body.get("data")
    if not isinstance(data, list) or len(data) != len(texts):
        raise MathSkillError("Unexpected embedding response shape")
    data_sorted = sorted(data, key=lambda item: item.get("index", 0))
    vectors = [list(map(float, item["embedding"])) for item in data_sorted]
    if profile["normalization"] == "l2":
        vectors = [_l2_normalize(v) for v in vectors]
    return vectors


def local_vectors(
    project,
    profile: dict,
    texts: list[str],
    *,
    query: bool = False,
    api_key: str | None = None,
    allow_remote: bool = False,
) -> list[list[float]]:
    """Encode text batches using the configured provider and verify dimension contract."""
    provider = profile.get("provider")
    if provider == "local_sentence_transformers":
        vectors = _embed_sentence_transformers(project, profile, texts, query=query)
    elif provider == "local_onnx":
        vectors = _embed_local_onnx(project, profile, texts, query=query)
    elif provider == "openai_compatible":
        vectors = _embed_openai_compatible(profile, texts, query=query, api_key=api_key, allow_remote=allow_remote)
    else:
        raise MathSkillError(
            "Semantic text embedding requires local_onnx, local_sentence_transformers, or openai_compatible profile; manual vectors have no text encoder"
        )

    if any(len(v) != profile["dimension"] for v in vectors):
        raise MathSkillError("Embedding dimension does not match profile")
    return vectors
