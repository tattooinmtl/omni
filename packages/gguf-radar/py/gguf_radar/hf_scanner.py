"""Zero-download Hugging Face GGUF and chat-template security scanner.

Supports:
- Public Hugging Face repositories with NO API token required
- Optional Hugging Face API token (`--token` or `HF_TOKEN`) for higher rate limits
  and private or gated repositories
- Single links (`https://huggingface.co/owner/repo`, direct `.gguf` blob/resolve URLs,
  or bare `owner/repo` IDs) as well as batch target lists
- Adaptive HTTP Range inspection that fetches only the GGUF header, alignment gap,
  and trailing overlay bytes past `expected_eof` without downloading multi-GB weights
"""

from __future__ import annotations

import hashlib
import json
import os
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any

from .parser import (
    IncompleteBufferError,
    inspect_slack_bytes,
    open_regular_file,
    parse_gguf_file,
    parse_gguf_partial_bytes,
    read_regular_file,
)
from .template_ast import TemplateFinding, TemplateForensicReport, analyze_chat_template
from .unused_tokens import tokenizer_anomalies

HF_HOST = "huggingface.co"
HF_API_BASE = f"https://{HF_HOST}/api/models"
USER_AGENT = "gguf-radar/0.1.8"
MAX_ZERO_SCALE_TENSORS_REPORTED = 20


class _SafeAuthRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Preserves Range headers on redirect while stripping HF tokens on CDN redirects."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        new_req = super().redirect_request(req, fp, code, msg, headers, newurl)
        if new_req is None:
            return None
        parsed = urllib.parse.urlparse(newurl)
        host = (parsed.hostname or "").lower()
        if not (host == HF_HOST or host.endswith(f".{HF_HOST}") or host == "hf.co"):
            new_req.remove_header("Authorization")
            new_req.remove_header("authorization")
        rng = req.get_header("Range")
        if rng:
            new_req.add_header("Range", rng)
        return new_req


_OPENER = urllib.request.build_opener(_SafeAuthRedirectHandler())


@dataclass
class ParsedHFTarget:
    raw: str
    repo_id: str
    revision: str = "main"
    filename: str | None = None


@dataclass
class FileScanResult:
    target: str
    source_type: str  # "local" | "hf_gguf" | "hf_tokenizer_config"
    verdict: str = "CLEAN"  # "CLEAN" | "SUSPICIOUS" | "MALICIOUS" | "ERROR"
    file_size: int | None = None
    bytes_inspected: int = 0
    gguf_version: int | None = None
    architecture: str = ""
    alignment: int | None = None
    expected_eof: int | None = None
    overlay_bytes: int = 0
    overlay_magic: list[str] = field(default_factory=list)
    overlay_entropy: float = 0.0
    slack_nonzero_bytes: int = 0
    zero_scale_data_blocks: int = 0
    # Zero-scale blocks with data in IQ tensors that have too few ordinary blocks to compare them with.
    zero_scale_uncompared_blocks: int = 0
    # Blocks with a scale that is not zero whose other unused bits hold data, for example under a zero sub-scale.
    partly_unused_data_blocks: int = 0
    dead_block_payloads: int = 0
    zero_scale_content: list[str] = field(default_factory=list)
    zero_scale_tensors: list[dict[str, Any]] = field(default_factory=list)
    neg_zero_scales: int = 0
    duplicate_keys: list[str] = field(default_factory=list)
    anomalies: list[str] = field(default_factory=list)
    template_risk_score: int = 0
    template_sha256: str = ""
    # The key of the template with the highest risk score. It is empty when the file has no template.
    template_key: str = ""
    template_findings: list[TemplateFinding] = field(default_factory=list)
    error: str | None = None


@dataclass
class RemoteTargetResult:
    target: str
    repo_id: str | None = None
    verdict: str = "CLEAN"
    files: list[FileScanResult] = field(default_factory=list)
    files_not_scanned: list[str] = field(default_factory=list)  # GGUF files that a limit left out
    error: str | None = None


def resolve_hf_token(explicit_token: str | None = None) -> str | None:
    """Returns explicit token if supplied, else falls back to HF_TOKEN env var, else None."""
    if explicit_token and explicit_token.strip():
        return explicit_token.strip()
    for env_key in ("HF_TOKEN", "HUGGING_FACE_HUB_TOKEN"):
        val = os.environ.get(env_key, "").strip()
        if val:
            return val
    return None


def parse_hf_target(raw: str) -> ParsedHFTarget | None:
    """Parses a Hugging Face URL or `owner/repo` string into a structured target.

    Returns None if `raw` looks like a local filesystem path.
    """
    s = raw.strip()
    if not s:
        return None

    # Existing local file or directory always takes priority
    p = Path(s)
    if p.exists() or s.startswith(("./", "../", "/", "~")) or s.lower().endswith(".gguf") and "://" not in s and ":" not in s:
        if not s.startswith(("http://", "https://")):
            return None

    if s.startswith(("http://", "https://")):
        u = urllib.parse.urlparse(s)
        host = (u.hostname or "").lower()
        if host not in (HF_HOST, f"www.{HF_HOST}", "hf.co", "www.hf.co"):
            return None
        parts = [urllib.parse.unquote(seg) for seg in u.path.split("/") if seg]
        if len(parts) < 2:
            raise ValueError(f"Invalid Hugging Face model URL: {raw}")
        repo_id = f"{parts[0]}/{parts[1]}"
        revision = "main"
        filename = None
        if len(parts) >= 4 and parts[2] in ("blob", "resolve", "raw"):
            revision = parts[3]
            if len(parts) >= 5:
                filename = "/".join(parts[4:])
        elif len(parts) >= 4 and parts[2] == "tree":
            revision = parts[3]
        # Also support ?show_file_info=model.gguf query links
        qs = urllib.parse.parse_qs(u.query)
        if not filename and "show_file_info" in qs and qs["show_file_info"]:
            filename = qs["show_file_info"][0]
        return ParsedHFTarget(raw=s, repo_id=repo_id, revision=revision, filename=filename)

    # Support `owner/repo:path/to/file.gguf` or bare `owner/repo`
    if ":" in s and not Path(s).drive:
        repo_part, file_part = s.split(":", 1)
        segs = [seg for seg in repo_part.split("/") if seg]
        if len(segs) == 2 and file_part:
            return ParsedHFTarget(raw=s, repo_id=f"{segs[0]}/{segs[1]}", filename=file_part)

    segs = [seg for seg in s.split("/") if seg]
    if len(segs) == 2 and all(seg not in (".", "..") for seg in segs):
        return ParsedHFTarget(raw=s, repo_id=f"{segs[0]}/{segs[1]}")

    return None


def _build_headers(token: str | None, extra: dict[str, str] | None = None) -> dict[str, str]:
    hdrs = {"User-Agent": USER_AGENT}
    if token:
        hdrs["Authorization"] = f"Bearer {token}"
    if extra:
        hdrs.update(extra)
    return hdrs


def _http_get_json(url: str, token: str | None = None, timeout: int = 25) -> Any:
    req = urllib.request.Request(url, headers=_build_headers(token, {"Accept": "application/json"}))
    with _OPENER.open(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8", errors="replace"))


def _http_fetch_range(
    url: str,
    start: int,
    end_inclusive: int,
    token: str | None = None,
    timeout: int = 30,
) -> tuple[bytes, int | None]:
    req = urllib.request.Request(
        url,
        headers=_build_headers(token, {"Range": f"bytes={start}-{end_inclusive}"}),
    )
    with _OPENER.open(req, timeout=timeout) as resp:
        status = getattr(resp, "status", 200)
        if status not in (200, 206):
            raise RuntimeError(f"Unexpected HTTP {status}")
        total_size: int | None = None
        cr = resp.headers.get("Content-Range", "")
        if "/" in cr:
            tail = cr.split("/")[-1].strip()
            if tail.isdigit():
                total_size = int(tail)
        elif status == 200:
            cl = resp.headers.get("Content-Length", "")
            if cl.isdigit():
                total_size = int(cl)
        data = resp.read()
        return data, total_size


CHAT_TEMPLATE_KEY = "tokenizer.chat_template"


# llama.cpp reads only the default template and the template named `tool_use`, and it uses
# `tool_use` as the default when the default is empty. These two templates are always analyzed,
# whatever the limits below say.
TOOL_USE_KEY = CHAT_TEMPLATE_KEY + ".tool_use"
PRIORITY_KEYS = frozenset({CHAT_TEMPLATE_KEY, TOOL_USE_KEY})


def gguf_template_texts(kv: dict[str, Any]) -> dict[str, str]:
    """The chat templates in GGUF metadata, by metadata key.

    `tokenizer.chat_template` is the default template and `tokenizer.chat_template.<name>` is a
    named one. llama.cpp uses a named template when the default is empty, so a payload can live
    in a key that a scan of the default alone would never read. The default template comes
    first, then `tool_use`, then the other named templates in order of their keys. Templates that
    are empty or only white space are left out, because they hold nothing to read.
    """
    found = {
        key: value
        for key, value in kv.items()
        if isinstance(value, str)
        and value.strip()
        and (key == CHAT_TEMPLATE_KEY or key.startswith(CHAT_TEMPLATE_KEY + "."))
    }
    rank = {CHAT_TEMPLATE_KEY: 0, TOOL_USE_KEY: 1}
    return dict(sorted(found.items(), key=lambda item: (rank.get(item[0], 2), item[0])))


# A crafted file can hold thousands of named templates, and each one costs analysis time.
# Besides the two templates in PRIORITY_KEYS, at most this many named templates are analyzed.
MAX_NAMED_TEMPLATES = 16
# The other templates are analyzed only while they add up to at most this many characters.
MAX_TEMPLATE_CHARS_TOTAL = 1024 * 1024
# Of one template, at most this many characters are analyzed, and that includes the two templates
# in PRIORITY_KEYS. The rest is not read.
MAX_TEMPLATE_CHARS = 1024 * 1024


def audit_templates(
    res: FileScanResult,
    templates: dict[str, str],
    priority: frozenset[str] | set[str] = PRIORITY_KEYS,
    not_kept: int = 0,
) -> None:
    """Analyzes the templates and stores the result in `res`.

    The findings of all analyzed templates are kept, and each one names the key of its template.
    The risk score, the fingerprint and `template_key` are those of the template with the highest
    risk score. The verdict follows from all findings, so it is the one of the worst template.

    The work is bounded, and a limit never hides a template silently:

    - The templates in `priority` come first and are always analyzed.
    - Of the other templates, at most `MAX_NAMED_TEMPLATES` with at most
      `MAX_TEMPLATE_CHARS_TOTAL` characters in total are analyzed. For the rest, a medium
      finding `too_many_chat_templates` says how many were not analyzed.
    - Of one template, at most `MAX_TEMPLATE_CHARS` characters are analyzed. For a longer one,
      a medium finding `chat_template_too_large` says that the rest was not read.

    Both findings give the verdict `SUSPICIOUS` at least.
    """
    ordered = [k for k in templates if k in priority] + [k for k in templates if k not in priority]
    findings: list[TemplateFinding] = []
    worst: tuple[str, TemplateForensicReport, str] | None = None
    skipped = not_kept
    chars = 0
    named = 0
    for key in ordered:
        text = templates[key]
        if key not in priority:
            chars += len(text)
            named += 1
            if named > MAX_NAMED_TEMPLATES or chars > MAX_TEMPLATE_CHARS_TOTAL:
                skipped += 1
                continue
        shown = text[:MAX_TEMPLATE_CHARS]
        rep = analyze_chat_template(shown)
        findings.extend(replace(f, template_key=key) for f in rep.findings)
        if len(text) > len(shown):
            findings.append(
                TemplateFinding(
                    severity="MEDIUM",
                    category="chat_template_too_large",
                    description=(
                        f"The template has {len(text):,} characters. Only the first {len(shown):,} were "
                        "analyzed, and the rest was not read"
                    ),
                    template_key=key,
                )
            )
        if worst is None or rep.risk_score > worst[1].risk_score:
            digest = hashlib.sha256(text.encode("utf-8", errors="replace")).hexdigest()
            worst = (key, rep, digest)
    if skipped:
        findings.append(
            TemplateFinding(
                severity="MEDIUM",
                category="too_many_chat_templates",
                description=(
                    f"The file holds {len(templates) + not_kept} chat templates. {skipped} of them were not analyzed, "
                    f"because the limits for templates other than the default and tool_use are "
                    f"{MAX_NAMED_TEMPLATES} templates and {MAX_TEMPLATE_CHARS_TOTAL:,} characters in total"
                ),
            )
        )
    if worst is not None:
        res.template_key = worst[0]
        res.template_risk_score = worst[1].risk_score
        res.template_sha256 = worst[2]
    res.template_findings = findings


def compute_verdict(res: FileScanResult) -> str:
    """Assigns CLEAN, SUSPICIOUS, MALICIOUS, or ERROR based on concrete findings."""
    if res.error:
        return "ERROR"

    severities = {f.severity for f in res.template_findings}
    if "CRITICAL" in severities:
        return "MALICIOUS"

    # Confirmed structural concealment or payload overlay
    if res.overlay_bytes > 0 and (res.overlay_magic or res.overlay_entropy >= 6.5 or res.overlay_bytes >= 65536):
        return "MALICIOUS"
    if res.slack_nonzero_bytes > 0:
        return "MALICIOUS"
    if res.zero_scale_content:
        return "MALICIOUS"

    # Bytes under a zero scale are normal quantizer output unless something about them says otherwise,
    # so zero_scale_data_blocks alone does not change the verdict.
    if (
        "HIGH" in severities
        or "MEDIUM" in severities
        or res.overlay_bytes > 0
        or res.dead_block_payloads > 0
        or res.neg_zero_scales > 0
        or res.duplicate_keys
        or res.anomalies
    ):
        return "SUSPICIOUS"

    return "CLEAN"


def _combine_verdicts(verdicts: list[str]) -> str:
    order = {"CLEAN": 0, "ERROR": 1, "SUSPICIOUS": 2, "MALICIOUS": 3}
    if not verdicts:
        return "CLEAN"
    if all(v == "ERROR" for v in verdicts):
        return "ERROR"
    return max(verdicts, key=lambda v: order.get(v, 0))


def scan_local_gguf(path: str | Path, max_dead_block_tensors: int | None = None) -> FileScanResult:
    """Scans a single local `.gguf` file without executing any template or payload."""
    p = Path(path)
    res = FileScanResult(target=str(p), source_type="local")
    try:
        rep = parse_gguf_file(
            p,
            inspect_slack=True,
            inspect_dead_blocks=True,
            max_dead_block_tensors=max_dead_block_tensors,
        )
        res.file_size = rep.file_size
        res.bytes_inspected = rep.file_size or 0
        res.gguf_version = rep.version
        res.alignment = rep.alignment
        res.expected_eof = rep.expected_eof_offset
        res.duplicate_keys = list(rep.duplicate_keys.keys())
        res.anomalies = list(rep.parser_anomalies)
        res.anomalies.extend(tokenizer_anomalies(rep))

        kv = rep.get_kv_dict_last_wins()
        res.architecture = str(kv.get("general.architecture", ""))

        for sf in rep.slack_findings:
            if sf.region == "eof_overlay":
                res.overlay_bytes = sf.byte_length
                res.overlay_magic = list(sf.magic_hits)
                res.overlay_entropy = sf.entropy
            else:
                res.slack_nonzero_bytes += sf.nonzero_bytes

        if rep.dead_block_report is not None:
            res.zero_scale_data_blocks = rep.dead_block_report.zero_scale_data_blocks
            res.zero_scale_uncompared_blocks = rep.dead_block_report.uncompared_zero_scale_blocks
            res.partly_unused_data_blocks = rep.dead_block_report.partly_unused_data_blocks
            res.dead_block_payloads = rep.dead_block_report.nonzero_payload_in_dead_blocks
            res.zero_scale_content = list(rep.dead_block_report.content_evidence)
            res.zero_scale_tensors = list(rep.dead_block_report.suspicious_tensors[:MAX_ZERO_SCALE_TENSORS_REPORTED])
            res.neg_zero_scales = rep.dead_block_report.neg_zero_scale_blocks

        audit_templates(res, gguf_template_texts(kv))
    except Exception as exc:
        res.error = str(exc)
    res.verdict = compute_verdict(res)
    return res


def _remote_gguf_url(repo_id: str, filename: str, revision: str) -> str:
    encoded_file = urllib.parse.quote(filename, safe="/")
    return f"https://{HF_HOST}/{repo_id}/resolve/{urllib.parse.quote(revision, safe='')}/{encoded_file}"


def _fetch_gguf_header(
    url: str,
    name: str,
    token: str | None = None,
    timeout: int = 30,
) -> tuple[Any, int, int | None]:
    """Reads the start of a remote GGUF file with Range requests until the tensor
    table is complete. Returns the parsed header, the bytes fetched and the file size.
    The header is None when it does not fit into the Range budget."""
    # Adaptive header Range budget up to 32 MB for very large vocabularies
    chunk_targets = [512 * 1024, 2 * 1024 * 1024, 6 * 1024 * 1024, 16 * 1024 * 1024, 32 * 1024 * 1024]
    buf = b""
    total_sz: int | None = None
    rep = None

    for target_end in chunk_targets:
        start_off = len(buf)
        if total_sz is not None and start_off >= total_sz:
            break
        req_end = target_end - 1 if total_sz is None else min(target_end - 1, total_sz - 1)
        chunk, t_sz = _http_fetch_range(url, start_off, req_end, token=token, timeout=timeout)
        buf += chunk
        if t_sz is not None:
            total_sz = t_sz
        try:
            parsed = parse_gguf_partial_bytes(buf, source_name=name, total_file_size=total_sz)
            if parsed.tensor_dir_complete or (total_sz is not None and len(buf) >= total_sz):
                rep = parsed
                break
        except IncompleteBufferError:
            if total_sz is not None and len(buf) >= total_sz:
                break
            continue
    return rep, len(buf), total_sz


def read_remote_gguf_metadata(
    repo_id: str,
    filename: str,
    revision: str = "main",
    token: str | None = None,
    timeout: int = 30,
) -> dict[str, Any]:
    """Returns the metadata of a remote `.gguf` file, read with Range requests."""
    url = _remote_gguf_url(repo_id, filename, revision)
    rep, _, _ = _fetch_gguf_header(url, f"{repo_id}/{filename}", token=token, timeout=timeout)
    if rep is None:
        raise ValueError("GGUF header exceeded 32 MB adaptive Range budget")
    return rep.get_kv_dict_last_wins()


def scan_remote_gguf_file(
    repo_id: str,
    filename: str,
    revision: str = "main",
    token: str | None = None,
    timeout: int = 30,
) -> FileScanResult:
    """Scans a remote Hugging Face `.gguf` file using zero-download HTTP Range requests."""
    url = _remote_gguf_url(repo_id, filename, revision)
    res = FileScanResult(target=f"{repo_id}/{filename}", source_type="hf_gguf")

    try:
        rep, buf_len, total_sz = _fetch_gguf_header(url, res.target, token=token, timeout=timeout)
        res.bytes_inspected = buf_len

        if rep is None:
            res.error = "GGUF header exceeded 32 MB adaptive Range budget"
            res.verdict = "ERROR"
            return res

        res.file_size = total_sz
        res.gguf_version = rep.version
        res.alignment = rep.alignment
        res.expected_eof = rep.expected_eof_offset
        res.duplicate_keys = list(rep.duplicate_keys.keys())
        res.anomalies = list(rep.parser_anomalies)
        res.anomalies.extend(tokenizer_anomalies(rep))

        kv = rep.get_kv_dict_last_wins()
        res.architecture = str(kv.get("general.architecture", ""))
        res.slack_nonzero_bytes = sum(sf.nonzero_bytes for sf in rep.slack_findings)

        # If header-to-data alignment gap extends beyond our initial header buffer, sample it remotely
        gap_len = rep.data_section_offset - rep.tensor_dir_end_offset
        if rep.tensor_dir_complete and gap_len > 0 and buf_len < rep.data_section_offset:
            sample_end = min(rep.data_section_offset, rep.tensor_dir_end_offset + 1024 * 1024) - 1
            if sample_end >= rep.tensor_dir_end_offset:
                gap_chunk, _ = _http_fetch_range(
                    url, rep.tensor_dir_end_offset, sample_end, token=token, timeout=timeout
                )
                res.bytes_inspected += len(gap_chunk)
                sf_gap = inspect_slack_bytes("remote_alignment_slack", rep.tensor_dir_end_offset, gap_chunk)
                if sf_gap.nonzero_bytes > 0:
                    res.slack_nonzero_bytes += sf_gap.nonzero_bytes
                    res.anomalies.append(
                        f"Non-zero hidden bytes ({sf_gap.nonzero_bytes} B sampled / {gap_len} B gap) "
                        f"in header alignment slack (entropy={sf_gap.entropy:.2f}, magic={sf_gap.magic_hits})"
                    )

        # Audit every embedded tokenizer.chat_template, named ones included
        audit_templates(res, gguf_template_texts(kv))

        # Inspect trailing bytes STRICTLY past `expected_eof_offset` (head + tail!)
        if total_sz is not None and rep.expected_eof_offset > 0 and total_sz > rep.expected_eof_offset:
            extra_len = total_sz - rep.expected_eof_offset
            head_end = min(total_sz - 1, rep.expected_eof_offset + 65535)
            overlay_sample, _ = _http_fetch_range(
                url, rep.expected_eof_offset, head_end, token=token, timeout=timeout
            )
            res.bytes_inspected += len(overlay_sample)

            if extra_len > 65536:
                tail_start = max(head_end + 1, total_sz - 65536)
                tail_chunk, _ = _http_fetch_range(
                    url, tail_start, total_sz - 1, token=token, timeout=timeout
                )
                res.bytes_inspected += len(tail_chunk)
                overlay_sample += tail_chunk

            sf_eof = inspect_slack_bytes("remote_eof_overlay", rep.expected_eof_offset, overlay_sample)
            if sf_eof.nonzero_bytes > 0 or extra_len >= max(rep.alignment, 4096):
                res.overlay_bytes = extra_len
                res.overlay_magic = list(sf_eof.magic_hits)
                res.overlay_entropy = sf_eof.entropy
                if sf_eof.nonzero_bytes > 0:
                    res.anomalies.append(
                        f"Trailing EOF overlay: {extra_len} extra bytes past final tensor "
                        f"({sf_eof.nonzero_bytes} non-zero sampled, entropy={sf_eof.entropy:.2f}, "
                        f"magic={sf_eof.magic_hits})"
                    )
    except urllib.error.HTTPError as exc:
        if exc.code in (401, 403):
            res.error = f"HTTP {exc.code} Unauthorized/Gated (provide --token or HF_TOKEN)"
        else:
            res.error = f"HTTP {exc.code}: {exc.reason}"
    except Exception as exc:
        res.error = str(exc)

    res.verdict = compute_verdict(res)
    return res


TEMPLATE_FILES = ("tokenizer_config.json", "chat_template.jinja", "chat_template.json")
# Version 5 of the Transformers library also loads every file `additional_chat_templates/<name>.jinja`
# as the template with that name.
ADDITIONAL_TEMPLATES_DIR = "additional_chat_templates"


# These files hold the default template or its path in version 5 of the Transformers library, and
# `tool_use.jinja` is the template that llama.cpp asks for. They are always read.
PRIORITY_ADDITIONAL_STEMS = ("default", "file", "tool_use")
# A `.jinja` file is one template, and only the first MAX_TEMPLATE_CHARS characters of it are analyzed.
MAX_TEMPLATE_FILE_BYTES = 4 * 1024 * 1024
# A JSON file is read completely, because the Transformers library reads it without a limit.
MAX_TEMPLATE_JSON_BYTES = 16 * 1024 * 1024


def template_file_limit(name: str) -> int:
    """How many bytes of a template file are read. A reader asks for one more byte, to see
    whether the file is longer."""
    return MAX_TEMPLATE_FILE_BYTES if name.endswith(".jinja") else MAX_TEMPLATE_JSON_BYTES


def audit_template_bytes(res: FileScanResult, name: str, raw: bytes, key: str | None = None) -> FileScanResult | None:
    """Audits the content of a template file, read with `template_file_limit(name) + 1` bytes at most.

    Local and remote scans share this function. A file longer than the limit is never reported as
    clean. The finding `chat_template_too_large` says that part of it was not read. A `.jinja` file
    is still analyzed up to the limit. A JSON file cannot be parsed in part, so it is not analyzed,
    and the finding is all that the result holds. Returns None when the file holds no template.
    """
    limit = template_file_limit(name)
    too_long = len(raw) > limit
    raw = raw[:limit]
    res.bytes_inspected = len(raw)
    found = None
    if not (too_long and not name.endswith(".jinja")):
        found = _audit_template_text(res, name, raw.decode("utf-8", errors="replace"), key)
    if too_long:
        res.template_findings.append(
            TemplateFinding(
                severity="MEDIUM",
                category="chat_template_too_large",
                description=f"The file has more than {limit:,} bytes. Only the first {limit:,} were read, "
                "and the rest was not read",
                template_key=res.template_key,
            )
        )
        return res
    return found


def additional_template_key(path: str | Path) -> str | None:
    """The key of a template in the folder `additional_chat_templates`, or None for another file.
    The files `default.jinja` and `file.jinja` set the default template, so they get its key."""
    parts = str(path).replace("\\", "/").split("/")
    if len(parts) >= 2 and parts[-2] == ADDITIONAL_TEMPLATES_DIR and parts[-1].endswith(".jinja"):
        stem = parts[-1][: -len(".jinja")]
        return "chat_template" if stem in ("default", "file") else f"chat_template.{stem}"
    return None


def additional_template_files(names: list[str]) -> tuple[list[str], int]:
    """The files of the form `additional_chat_templates/<name>.jinja` among `names`, and the number of
    files that were cut off.

    The files `default.jinja`, `file.jinja` and `tool_use.jinja` come first and are always read. Of
    the other files, at most `MAX_NAMED_TEMPLATES` are read, in the order of their names."""
    found = sorted(
        n
        for n in names
        if n.startswith(ADDITIONAL_TEMPLATES_DIR + "/") and n.endswith(".jinja") and n.count("/") == 1
    )
    first = [f"{ADDITIONAL_TEMPLATES_DIR}/{stem}.jinja" for stem in PRIORITY_ADDITIONAL_STEMS]
    first = [n for n in first if n in found]
    rest = [n for n in found if n not in first]
    return first + rest[:MAX_NAMED_TEMPLATES], max(0, len(rest) - MAX_NAMED_TEMPLATES)


def _too_many_additional_templates(target: str, source_type: str, total: int, cut: int) -> FileScanResult:
    res = FileScanResult(target=target, source_type=source_type)
    res.template_findings.append(
        TemplateFinding(
            severity="MEDIUM",
            category="too_many_chat_templates",
            description=(
                f"The folder {ADDITIONAL_TEMPLATES_DIR} holds {total} template files. "
                f"{cut} of them were not analyzed, because the limit is {MAX_NAMED_TEMPLATES} files "
                "besides default.jinja, file.jinja and tool_use.jinja"
            ),
        )
    )
    res.verdict = compute_verdict(res)
    return res


# In a template file, entries named `default` or `tool_use` are analyzed outside the limits, up to
# this many for each name.
MAX_ENTRIES_PER_PRIORITY_NAME = 4


def _list_or_dict_entries(tmpl: Any) -> Iterator[tuple[str, Any]]:
    """The (name, template) pairs of a list or mapping, one at a time, so that nothing is stored."""
    if isinstance(tmpl, dict):
        for k, v in tmpl.items():
            yield str(k), v
    elif isinstance(tmpl, list):
        for i, x in enumerate(tmpl):
            if isinstance(x, dict):
                yield (x["name"] if isinstance(x.get("name"), str) else str(i)), x.get("template")


def _collect_file_templates(name: str, text: str) -> tuple[dict[str, str], set[str], int]:
    """The chat templates held by a template file, by key, the keys that are always analyzed, and
    the number of templates that were counted but not kept.

    A `.jinja` file is one template. In `tokenizer_config.json` and `chat_template.json`, the
    `chat_template` value is a string, a list of `{"name": ..., "template": ...}` objects or a
    mapping from names to templates. The template named `default` has the key `chat_template`
    and any other name has the key `chat_template.<name>`. A list item without a name gets its
    position as name. A key that is already taken gets the suffix `#<number>`, so that no
    template replaces another.

    The Transformers library keeps the last entry of a repeated name, and other runtimes may use
    the first, so the entries named `default` or `tool_use` are always analyzed: all of them up
    to `MAX_ENTRIES_PER_PRIORITY_NAME`, and for more of them the first ones and the last one.
    Besides these, at most `MAX_NAMED_TEMPLATES` templates are ever analyzed. Everything else is
    only counted, and its text is not kept, so the time and the memory of this function do not
    grow with the number of entries beyond a single pass.
    """
    if name.endswith(".jinja"):
        return ({"chat_template": text} if text.strip() else {}), {"chat_template"}, 0
    cfg = json.loads(text)
    tmpl = cfg.get("chat_template") if isinstance(cfg, dict) else None
    if isinstance(tmpl, str):
        return ({"chat_template": tmpl} if tmpl.strip() else {}), {"chat_template"}, 0
    kept: dict[str, str] = {}
    priority: set[str] = set()
    next_suffix: dict[str, int] = {}
    seen: dict[str, int] = {"chat_template": 0, "chat_template.tool_use": 0}
    pending: dict[str, str] = {}  # the latest entry of a priority name beyond the first ones
    others = 0
    dropped = 0

    def keep(base: str, value: str, is_priority: bool) -> None:
        key = base
        while key in kept:
            n = next_suffix.get(base, 1)
            next_suffix[base] = n + 1
            key = f"{base}#{n}"
        kept[key] = value
        if is_priority:
            priority.add(key)

    def keep_other(base: str, value: str) -> None:
        nonlocal others, dropped
        if others < MAX_NAMED_TEMPLATES:
            others += 1
            keep(base, value, False)
        else:
            dropped += 1

    for label, value in _list_or_dict_entries(tmpl):
        if not (isinstance(value, str) and value.strip()):
            continue
        base = "chat_template" if label == "default" else f"chat_template.{label}"
        if base not in seen:
            keep_other(base, value)
            continue
        seen[base] += 1
        if seen[base] < MAX_ENTRIES_PER_PRIORITY_NAME:
            keep(base, value, True)
        else:
            if base in pending:
                keep_other(base, pending[base])
            pending[base] = value
    for base, value in pending.items():
        keep(base, value, True)
    ordered = dict(sorted(kept.items(), key=lambda kv: (kv[0] not in priority,)))
    return ordered, priority, dropped


def _templates_from_text(name: str, text: str) -> dict[str, str]:
    return _collect_file_templates(name, text)[0]


def _audit_template_text(
    res: FileScanResult, name: str, text: str, key: str | None = None
) -> FileScanResult | None:
    templates, priority, dropped = _collect_file_templates(name, text)
    if key is not None and templates:
        templates = {key: next(iter(templates.values()))}
        priority = {key}
        dropped = 0
    if not templates:
        return None
    audit_templates(res, templates, priority, dropped)
    return res


def scan_local_template_file(path: str | Path) -> FileScanResult:
    """Audits a local `tokenizer_config.json`, `chat_template.json` or
    `chat_template.jinja`: the chat template of a Safetensors or PyTorch model."""
    p = Path(path)
    res = FileScanResult(target=str(p), source_type="local_template")
    try:
        f, size = open_regular_file(p)
        with f:
            raw = f.read(template_file_limit(p.name) + 1)
        res.file_size = size
        if audit_template_bytes(res, p.name, raw, additional_template_key(p)) is None:
            res.anomalies.append("No chat template in this file")
            res.verdict = "CLEAN"
            return res
    except Exception as exc:
        res.error = str(exc)
    res.verdict = compute_verdict(res)
    return res


def list_repo_files(
    repo_id: str,
    revision: str = "main",
    token: str | None = None,
    timeout: int = 30,
) -> list[str]:
    """Lists the file names of a Hugging Face repository through the Hub API."""
    api_url = f"{HF_API_BASE}/{repo_id}"
    if revision != "main":
        api_url += f"/revision/{urllib.parse.quote(revision, safe='')}"
    meta = _http_get_json(api_url, token=token, timeout=timeout)
    return [s["rfilename"] for s in meta.get("siblings") or [] if s.get("rfilename")]


def read_repo_file(
    repo_id: str,
    filename: str,
    revision: str = "main",
    token: str | None = None,
    timeout: int = 20,
    max_bytes: int = 4 * 1024 * 1024,
) -> bytes:
    """Reads the first `max_bytes` of a file in a Hugging Face repository. Raises
    `urllib.error.HTTPError` when the file is missing or cannot be read."""
    url = (f"https://{HF_HOST}/{repo_id}/resolve/{urllib.parse.quote(revision, safe='')}/"
           f"{urllib.parse.quote(filename, safe='/')}")
    req = urllib.request.Request(url, headers=_build_headers(token))
    with _OPENER.open(req, timeout=timeout) as resp:
        return resp.read(max_bytes)


def _scan_remote_template_file(
    repo_id: str,
    filename: str = "tokenizer_config.json",
    revision: str = "main",
    token: str | None = None,
    timeout: int = 20,
) -> FileScanResult | None:
    """Audits the chat template in a repository's template file. A file that
    cannot be read is an ERROR, never CLEAN: a gated repository answers 401."""
    res = FileScanResult(target=f"{repo_id}/{filename}", source_type="hf_template")
    try:
        raw = read_repo_file(
            repo_id, filename, revision, token, timeout, max_bytes=template_file_limit(filename) + 1
        )
        res.file_size = len(raw)
        if audit_template_bytes(res, filename, raw, additional_template_key(filename)) is None:
            return None
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            return None
        if exc.code in (401, 403):
            res.error = f"HTTP {exc.code}: gated or private repository, template not read (supply --token or HF_TOKEN)"
        else:
            res.error = f"HTTP {exc.code}: {exc.reason}"
    except Exception as exc:
        res.error = str(exc)

    res.verdict = compute_verdict(res)
    return res


def scan_hf_target(
    raw_target: str,
    token: str | None = None,
    max_files_per_repo: int | None = None,
    include_tokenizer_config: bool = True,
    timeout: int = 30,
) -> RemoteTargetResult:
    """Scans a single Hugging Face repository URL, direct `.gguf` link, or `owner/repo` ID."""
    parsed = parse_hf_target(raw_target)
    if parsed is None:
        return RemoteTargetResult(
            target=raw_target,
            verdict="ERROR",
            error=f"Not a valid Hugging Face URL or repository ID: {raw_target}",
        )

    out = RemoteTargetResult(target=raw_target, repo_id=parsed.repo_id)

    # Direct file URL (e.g. /blob/main/model.gguf or /resolve/main/model.gguf)
    if parsed.filename:
        if parsed.filename.lower().endswith(".gguf"):
            f_res = scan_remote_gguf_file(
                parsed.repo_id, parsed.filename, revision=parsed.revision, token=token, timeout=timeout
            )
            out.files.append(f_res)
        elif parsed.filename.rsplit("/", 1)[-1] in TEMPLATE_FILES or (
            parsed.filename.startswith(ADDITIONAL_TEMPLATES_DIR + "/") and parsed.filename.endswith(".jinja")
        ):
            t_res = _scan_remote_template_file(
                parsed.repo_id, parsed.filename, revision=parsed.revision, token=token, timeout=timeout
            )
            if t_res:
                out.files.append(t_res)
        else:
            out.error = (f"Unsupported remote file type: {parsed.filename} "
                         f"(expected .gguf, {', '.join(TEMPLATE_FILES)})")
            out.verdict = "ERROR"
            return out
        out.verdict = _combine_verdicts([f.verdict for f in out.files])
        return out

    # Repository URL or `owner/repo`: enumerate files via Hub API (works with or without token)
    try:
        api_url = f"{HF_API_BASE}/{parsed.repo_id}"
        if parsed.revision != "main":
            api_url += f"/revision/{urllib.parse.quote(parsed.revision, safe='')}"
        meta = _http_get_json(api_url, token=token, timeout=timeout)
    except urllib.error.HTTPError as exc:
        if exc.code in (401, 403):
            out.error = f"HTTP {exc.code} Unauthorized/Gated repository (supply --token or set HF_TOKEN)"
        elif exc.code == 404:
            out.error = f"Repository not found (404): {parsed.repo_id}"
        else:
            out.error = f"Hugging Face API error HTTP {exc.code}: {exc.reason}"
        out.verdict = "ERROR"
        return out
    except Exception as exc:
        out.error = f"Failed to query Hugging Face API: {exc}"
        out.verdict = "ERROR"
        return out

    siblings = meta.get("siblings") or []
    rfilenames = [s.get("rfilename", "") for s in siblings if s.get("rfilename")]
    # Every GGUF file is scanned. A file name says nothing about what a file holds, and a later
    # shard of a split model is a GGUF file with its own header and its own end.
    gguf_files = [fn for fn in rfilenames if fn.lower().endswith(".gguf")]

    tmpl_files = [fn for fn in TEMPLATE_FILES if fn in rfilenames]
    extra_files, extra_cut = additional_template_files(rfilenames)
    extra_total = len(extra_files) + extra_cut
    tmpl_files += extra_files

    if not gguf_files and not tmpl_files:
        out.error = "No .gguf files or chat template files found in repository"
        out.verdict = "CLEAN"
        return out

    limit = len(gguf_files) if max_files_per_repo is None else max(0, max_files_per_repo)
    out.files_not_scanned = [f"{parsed.repo_id}/{fn}" for fn in gguf_files[limit:]]
    for fn in gguf_files[:limit]:
        out.files.append(
            scan_remote_gguf_file(
                parsed.repo_id, fn, revision=parsed.revision, token=token, timeout=timeout
            )
        )

    if include_tokenizer_config:
        for fn in tmpl_files:
            t_res = _scan_remote_template_file(
                parsed.repo_id, fn, revision=parsed.revision, token=token, timeout=timeout
            )
            if t_res is not None:
                out.files.append(t_res)
        if extra_cut:
            out.files.append(
                _too_many_additional_templates(
                    f"{parsed.repo_id}/{ADDITIONAL_TEMPLATES_DIR}", "hf_template", extra_total, extra_cut
                )
            )

    out.verdict = _combine_verdicts([f.verdict for f in out.files])
    if out.files_not_scanned and out.verdict == "CLEAN":
        # The target was not read completely, so it is reported like a target that could not be read.
        out.verdict = "ERROR"
        out.error = (
            f"{len(out.files_not_scanned)} GGUF file(s) were not scanned because of --max-files, "
            "so the repository was not checked completely"
        )
    return out


MAX_TARGET_LIST_BYTES = 4 * 1024 * 1024


def load_target_list(list_path: str | Path) -> list[str]:
    """Loads scan targets from a text file (one URL, repo ID, or local path per line)."""
    targets: list[str] = []
    text = read_regular_file(list_path, MAX_TARGET_LIST_BYTES).decode("utf-8")
    # Only line feeds and carriage returns end a line. `splitlines` also splits on other characters.
    for line in text.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        targets.append(stripped)
    return targets


def scan_targets(
    targets: list[str],
    token: str | None = None,
    workers: int = 4,
    max_files_per_repo: int | None = None,
    timeout: int = 30,
) -> list[RemoteTargetResult]:
    """Scans a mixed list of local `.gguf` files, directories, and Hugging Face links."""
    expanded: list[tuple[str, str]] = []  # (kind, value)
    cut_folders: dict[str, tuple[int, int]] = {}
    for t in targets:
        p = Path(t).expanduser()
        if p.exists():
            if p.is_dir():
                found = sorted(p.rglob("*.gguf")) + sorted(
                    f for n in TEMPLATE_FILES for f in p.rglob(n)
                )
                for folder in sorted(d for d in p.rglob(ADDITIONAL_TEMPLATES_DIR) if d.is_dir()):
                    names = [f"{ADDITIONAL_TEMPLATES_DIR}/{f.name}" for f in folder.glob("*.jinja") if f.is_file()]
                    files, cut = additional_template_files(names)
                    found += [folder / n.split("/", 1)[1] for n in files]
                    if cut:
                        cut_folders[str(folder)] = (len(files) + cut, cut)
                found = list(dict.fromkeys(found))
                if not found:
                    expanded.append(("local_empty", str(p)))
                else:
                    for g in found:
                        expanded.append(("local", str(g)))
                    for folder_name in cut_folders:
                        expanded.append(("local_cut", folder_name))
                    cut_folders = {}
            else:
                expanded.append(("local", str(p)))
        else:
            hf = parse_hf_target(t)
            if hf is not None:
                expanded.append(("hf", t))
            else:
                expanded.append(("missing", t))

    def _run_one(item: tuple[str, str]) -> RemoteTargetResult:
        kind, val = item
        if kind == "local":
            is_template = Path(val).name in TEMPLATE_FILES or (
                Path(val).parent.name == ADDITIONAL_TEMPLATES_DIR and val.endswith(".jinja")
            )
            f_res = scan_local_template_file(val) if is_template else scan_local_gguf(val)
            return RemoteTargetResult(target=val, verdict=f_res.verdict, files=[f_res], error=f_res.error)
        if kind == "local_cut":
            names = [f"{ADDITIONAL_TEMPLATES_DIR}/{f.name}" for f in Path(val).glob("*.jinja") if f.is_file()]
            files, cut = additional_template_files(names)
            f_res = _too_many_additional_templates(val, "local_template", len(files) + cut, cut)
            return RemoteTargetResult(target=val, verdict=f_res.verdict, files=[f_res])
        if kind == "local_empty":
            return RemoteTargetResult(target=val, verdict="CLEAN", error="No .gguf or chat template files found in directory")
        if kind == "missing":
            return RemoteTargetResult(
                target=val,
                verdict="ERROR",
                error=f"Local path does not exist and is not a valid Hugging Face URL/repo ID: {val}",
            )
        return scan_hf_target(val, token=token, max_files_per_repo=max_files_per_repo, timeout=timeout)

    if len(expanded) <= 1 or workers <= 1:
        return [_run_one(it) for it in expanded]

    results_by_idx: dict[int, RemoteTargetResult] = {}
    with ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
        fut_map = {pool.submit(_run_one, it): idx for idx, it in enumerate(expanded)}
        for fut in as_completed(fut_map):
            idx = fut_map[fut]
            results_by_idx[idx] = fut.result()
    return [results_by_idx[i] for i in range(len(expanded))]
