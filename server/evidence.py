"""Text helpers for the UI: citations, evidence highlights, terms and split-quality notes.

Everything here is local string work. Nothing calls a model.
"""
from __future__ import annotations

import math
import re
from collections import Counter
from typing import Dict, List, Optional, Sequence, Set, Tuple

STOP = set(
    """a about above after again against all also am an and any are as at be because been before
    being below between both but by can could did do does doing down during each either etc few for
    from further had has have having he her here hers herself him himself his how i if in into is it
    its itself just let me more most my myself no nor not now of off on once only or other our ours
    ourselves out over own same she should so some such than that the their theirs them themselves
    then there these they this those through to too under until up very was we were what when where
    which while who whom why will with would you your yours yourself yourselves""".split()
)
# Words that show up in answers because of how the model phrases them, not
# because of what the passage says.
ANSWER_NOISE = {"based", "provided", "context", "document", "documents", "says", "according", "mentions", "states"}

_WORD = re.compile(r"[a-z0-9][a-z0-9'\-]*")
_CITE_GROUP = re.compile(r"\[\s*((?:source|passage|context)?\s*\d+(?:\s*(?:,|;|-|–|and)\s*(?:source|passage)?\s*\d+)*)\s*\]", re.I)
_CITE_ONE = re.compile(r"\[(\d+)\]")
_SENT_SPLIT = re.compile(r"(?<=[.!?])\s+|\s+(?=(?:Q|A):\s)")


def words(text: str) -> List[str]:
    return _WORD.findall(text.lower())


def content_words(text: str) -> List[str]:
    return [w for w in words(text) if len(w) > 2 and w not in STOP and w not in ANSWER_NOISE]


# ---------------------------------------------------------------- citations


def normalize_citations(answer: str, n_sources: int) -> str:
    """Rewrite [1, 2], [1-3] and [Source 2] as [1][2] so the UI only handles [n]."""

    def repl(m: re.Match) -> str:
        body = re.sub(r"(?i)source|passage|context", "", m.group(1))
        nums: List[int] = []
        for part in re.split(r"\s*(?:,|;|and)\s*", body.strip()):
            part = part.strip()
            rng = re.fullmatch(r"(\d+)\s*[-–]\s*(\d+)", part)
            if rng:
                a, b = int(rng.group(1)), int(rng.group(2))
                nums.extend(range(a, b + 1) if 0 < b - a < 10 else [a, b])
            elif part.isdigit():
                nums.append(int(part))
        nums = [n for n in dict.fromkeys(nums) if 1 <= n <= n_sources]
        if not nums:
            return m.group(0)
        return "".join(f"[{n}]" for n in nums)

    return _CITE_GROUP.sub(repl, answer)


def cited_numbers(answer: str, n_sources: int) -> Set[int]:
    return {int(n) for n in _CITE_ONE.findall(answer) if 1 <= int(n) <= n_sources}


def strip_citations(text: str) -> str:
    return re.sub(r"\s?\[\d+\]", "", text)


def _answer_units(answer: str) -> List[str]:
    units: List[str] = []
    for line in answer.splitlines():
        line = line.strip()
        if not line:
            units.append("")
            continue
        if re.match(r"^([-*+]|\d+[.)])\s", line):
            units.append(line)
        else:
            units.extend(s for s in re.split(r"(?<=[.!?])\s+(?=[A-Z*])", line) if s)
    return units


def segments_by_citation(answer: str) -> Dict[int, List[str]]:
    """Map each citation number to the parts of the answer that cite it.

    A cited line that ends with a colon ("can be reduced by: [1]") also takes the
    uncited list items under it, because that is where the content is.
    """
    units = _answer_units(answer)
    out: Dict[int, List[str]] = {}
    i = 0
    while i < len(units):
        unit = units[i]
        nums = [int(n) for n in _CITE_ONE.findall(unit)]
        if nums:
            parts = [strip_citations(unit)]
            if strip_citations(unit).rstrip().endswith(":"):
                j = i + 1
                while j < len(units) and j - i <= 12:
                    nxt = units[j]
                    if not nxt:
                        if j + 1 < len(units) and re.match(r"^([-*+]|\d+[.)])\s", units[j + 1] or ""):
                            j += 1
                            continue
                        break
                    if _CITE_ONE.search(nxt):
                        break
                    parts.append(nxt)
                    j += 1
            for n in nums:
                out.setdefault(n, []).extend(parts)
        i += 1
    return out


# ---------------------------------------------------------------- evidence


def sentence_spans(text: str, start: int = 0) -> List[Tuple[int, int]]:
    spans: List[Tuple[int, int]] = []
    pos = start
    for m in _SENT_SPLIT.finditer(text, start):
        if m.start() > pos:
            spans.append((pos, m.start()))
        pos = m.end()
    if pos < len(text):
        spans.append((pos, len(text)))
    return [(a, b) for a, b in spans if text[a:b].strip()]


def body_start(text: str, header: Optional[str]) -> int:
    if header and text.startswith(header):
        return len(header) + (1 if text[len(header):len(header) + 1] == " " else 0)
    return 0


def best_evidence(text: str, segments: Sequence[str], header: Optional[str] = None) -> str:
    """The sentence (or run of sentences) in a passage that best matches what cites it.

    Scored by shared content words, so it needs no extra model call. Returns ''
    when nothing matches well enough to highlight honestly.
    """
    query = set(content_words(" ".join(segments)))
    if not query:
        return ""
    spans = sentence_spans(text, body_start(text, header))
    scored = []
    for a, b in spans:
        ws = set(content_words(text[a:b]))
        shared = len(ws & query)
        scored.append((shared / math.sqrt(len(ws) + 1), shared, a, b))
    if not scored:
        return ""
    best_i = max(range(len(scored)), key=lambda k: (scored[k][0], scored[k][1]))
    score, shared, a, b = scored[best_i]
    if shared < 2:
        return ""
    end = b
    for k in range(best_i + 1, min(best_i + 3, len(scored))):
        s2, sh2, _, b2 = scored[k]
        if sh2 >= 2 and s2 >= 0.5 * score:
            end = b2
        else:
            break
    # Skip a leading "Q: " or "A: " label so the highlight starts at the words.
    label = re.match(r"(?:Q|A):\s*", text[a:end])
    if label:
        a += label.end()
    return text[a:end].strip()


# ---------------------------------------------------------------- documents


def frequent_terms(text: str, limit: int = 7) -> List[Tuple[str, int]]:
    counts = Counter(w for w in words(text) if len(w) > 3 and w not in STOP and not w.isdigit())
    common = [(w, c) for w, c in counts.most_common() if c >= 2][:limit]
    if len(common) < 3:
        common = counts.most_common(min(limit, 6))
    return common


def detect_header(pages: Sequence[str]) -> Optional[str]:
    """A running header: the same first line on most pages of a document."""
    firsts = []
    for text in pages:
        lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
        if lines:
            firsts.append(re.sub(r"\s+", " ", lines[0]))
    if len(firsts) < 2:
        return None
    line, count = Counter(firsts).most_common(1)[0]
    if count >= 2 and count >= 0.6 * len(firsts) and len(line) <= 120:
        return line
    return None


def suggestions(texts: Sequence[str], limit: int = 4) -> List[str]:
    """Questions that appear in the documents, spread across passages."""
    per_passage: List[List[str]] = []
    seen: Set[str] = set()
    for text in texts:
        found = []
        for m in re.finditer(r"(?:Q:\s*)?([A-Z][^?.!:]{8,110}\?)", text):
            q = m.group(1).strip()
            key = q.lower()
            if key not in seen and len(q.split()) <= 16:
                seen.add(key)
                found.append(q)
        per_passage.append(found)
    out: List[str] = []
    depth = 0
    while len(out) < limit and any(len(f) > depth for f in per_passage):
        for found in per_passage:
            if depth < len(found) and len(out) < limit:
                out.append(found[depth])
        depth += 1
    return out


def _last_sentence(text: str) -> str:
    spans = sentence_spans(text)
    s = text[spans[-1][0]:spans[-1][1]].strip() if spans else text.strip()
    return re.sub(r"^(?:Q|A):\s*", "", s)


_ENDS_CLEAN = tuple('.!?:"”’)')


def boundary_notes(groups: Sequence[Tuple[Optional[int], Sequence[Dict]]], header: Optional[str]) -> Dict[str, Dict[str, List[str]]]:
    """Notes about passages cut at a page break, keyed by chunk id.

    groups: (page number, passages on that page in order). Each passage has 'id' and 'text'.
    """
    notes: Dict[str, Dict[str, List[str]]] = {}

    def add(cid: str, where: str, msg: str) -> None:
        notes.setdefault(cid, {"start": [], "end": []})[where].append(msg)

    pages = [g for g in groups if g[0] is not None and g[1]]  # TXT files have no pages
    for gi, (page, plist) in enumerate(pages):
        first, last = plist[0], plist[-1]
        if gi > 0:
            prev_page, prev = pages[gi - 1][0], pages[gi - 1][1][-1]
            body = first["text"][body_start(first["text"], header):].lstrip()
            prev_end = prev["text"].rstrip()
            if body[:1].islower() or (prev_end and not prev_end.endswith(_ENDS_CLEAN)):
                add(first["id"], "start", f"Starts mid-sentence. The sentence begins at the end of page {prev_page}.")
            elif prev_end.endswith("?"):
                add(first["id"], "start", f"Starts with an answer whose question is on page {prev_page}.")
        if gi < len(pages) - 1:
            next_page, nxt = pages[gi + 1][0], pages[gi + 1][1][0]
            end = last["text"].rstrip()
            next_body = nxt["text"][body_start(nxt["text"], header):].lstrip()
            if (end and not end.endswith(_ENDS_CLEAN)) or next_body[:1].islower():
                add(last["id"], "end", f"Ends mid-sentence. The sentence finishes on page {next_page}, in a different passage.")
            elif end.endswith("?"):
                add(last["id"], "end", f"Ends with the question “{_last_sentence(end)}”. Its answer starts page {next_page}, in a different passage.")
    return notes
