import re
from collections import defaultdict
from uuid import uuid4

from errors import RequestError


LINES = re.compile(r"[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+\Z")
FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})")
FENCE_END = re.compile(r"^ {0,3}(`+|~+)[ \t]*$")
HEADING = re.compile(r"^ {0,3}#{1,6}(?:\s|$)")
IMAGE = re.compile(r"^ {0,3}!\[[^\]]*\]\([^)]+\)\s*$")
RAW = re.compile(r"^(?: {4}|\t| {0,3}(?:[>*_#<|~\-\[]|\d+[.)]\s|=+[ \t]*(?:\r|\n|$)))")
REWRITEABLE = ("paragraph", "heading")


def split(markdown):
    lines = LINES.findall(markdown)
    blocks = []
    start = 0
    while start < len(lines):
        line = lines[start]
        opening = FENCE.match(line)
        end = start + 1
        if opening:
            kind = "code"
            while end < len(lines):
                closing = FENCE_END.match(lines[end].rstrip("\r\n"))
                end += 1
                if closing and closing[1][0] == opening[1][0] and len(closing[1]) >= len(opening[1]):
                    break
        elif HEADING.match(line):
            kind = "heading"
        elif IMAGE.match(line):
            kind = "image"
        elif not line.strip():
            kind = "raw"
        else:
            while end < len(lines):
                following = lines[end]
                if not following.strip() or HEADING.match(following) or IMAGE.match(following) or FENCE.match(following):
                    break
                end += 1
            kind = "raw" if any(RAW.match(part) for part in lines[start:end]) else "paragraph"
        while end < len(lines) and not lines[end].strip():
            end += 1
        blocks.append({"type": kind, "text": "".join(lines[start:end])})
        start = end
    return blocks or [{"type": "paragraph", "text": ""}]


def body_and_boundary(text):
    boundary = len(text)
    while boundary and text[boundary - 1] in " \t\r\n":
        boundary -= 1
    while boundary < len(text) and text[boundary] in " \t":
        boundary += 1
    return text[:boundary], text[boundary:]


def match_keys(blocks):
    positions = defaultdict(list)
    for index, block in enumerate(blocks):
        body, _ = body_and_boundary(block["text"])
        positions[block["type"], body].append(index)
    return positions


def reconcile(previous, markdown):
    changed = split(markdown)
    old_positions = match_keys(previous)
    new_positions = match_keys(changed)
    match = {}
    for key, old_indexes in old_positions.items():
        new_indexes = new_positions.get(key, [])
        if len(old_indexes) != len(new_indexes) and any(previous[index]["locked"] for index in old_indexes):
            continue
        match.update(zip(old_indexes, new_indexes))

    # 변경 전후의 동일 블록 사이에서 대응이 분명한 편집은 원래 ID를 유지한다.
    anchors = [(-1, -1), *sorted(match.items()), (len(previous), len(changed))]
    if all(left[1] < right[1] for left, right in zip(anchors, anchors[1:])):
        for (old_from, new_from), (old_to, new_to) in zip(anchors, anchors[1:]):
            span = old_to - old_from - 1
            if span != new_to - new_from - 1:
                continue
            for offset in range(1, span + 1):
                old_index, new_index = old_from + offset, new_from + offset
                if span == 1 or not previous[old_index]["locked"]:
                    match[old_index] = new_index

    if any(block["locked"] and index not in match for index, block in enumerate(previous)):
        raise RequestError("BLOCK_LOCKED", "고정 블록의 위치를 확인할 수 없습니다. 고정을 해제한 뒤 다시 저장하세요.")

    originals = {new_index: previous[old_index] for old_index, new_index in match.items()}
    for index, block in enumerate(changed):
        original = originals.get(index)
        block["id"] = original["id"] if original else str(uuid4())
        block["locked"] = original["locked"] if original else False
    return changed


def replace_block(blocks, block_id, text):
    index = next(index for index, block in enumerate(blocks) if block["id"] == block_id)
    previous = blocks[index]
    leading = [{"type": block["type"], "text": block["text"]} for block in blocks[:index]]
    trailing = [{"type": block["type"], "text": block["text"]} for block in blocks[index + 1:]]
    prefix = "".join(block["text"] for block in leading)
    suffix = "".join(block["text"] for block in trailing)
    body, _ = body_and_boundary(text)
    _, boundary = body_and_boundary(previous["text"])
    for candidate in (text, body + boundary):
        updated = split(prefix + candidate + suffix)
        stop = len(updated) - len(trailing)
        if stop < index or updated[:index] != leading or updated[stop:] != trailing:
            continue
        replacement = updated[index:stop]
        for offset, part in enumerate(replacement):
            part["id"] = previous["id"] if offset == 0 else str(uuid4())
            part["locked"] = previous["locked"] if offset == 0 else False
        return [*blocks[:index], *replacement, *blocks[index + 1:]]
    raise RequestError("BLOCK_UNSUPPORTED", "이웃 블록의 경계가 달라집니다. 구분 줄을 유지해 다시 저장하세요.")


def propose_replacement(block, markdown):
    if not isinstance(markdown, str) or not markdown.strip():
        raise RequestError("AI_INVALID_RESPONSE", "선택한 블록에 적용할 수정 내용을 확인할 수 없습니다.")
    body, _ = body_and_boundary(markdown)
    parts = split(body)
    if len(parts) != 1 or parts[0]["type"] != block["type"]:
        raise RequestError("AI_INVALID_RESPONSE", "선택한 블록과 같은 형식의 수정 하나가 필요합니다.")
    _, boundary = body_and_boundary(block["text"])
    return body + boundary
