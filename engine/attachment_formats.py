import re
import struct
import zlib


PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
PNG_CHANNELS = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}
PNG_BIT_DEPTHS = {0: (1, 2, 4, 8, 16), 2: (8, 16), 3: (1, 2, 4, 8), 4: (8, 16), 6: (8, 16)}
ADAM7_PASSES = ((0, 0, 8, 8), (4, 0, 8, 8), (0, 4, 4, 8), (2, 0, 4, 4), (0, 2, 2, 4), (1, 0, 2, 2), (0, 1, 1, 2))
MAX_PNG_SCAN_BYTES = 128 * 1024 * 1024
MAX_IMAGE_PIXELS = 32_000_000
JPEG_FRAME_MARKERS = (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF)
CONTROL_BYTES = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]")


def decode_text(data):
    text = data.decode("utf-8")
    if CONTROL_BYTES.search(text):
        raise ValueError("invalid text control character")
    return text


def png_scanlines(width, height, bits_per_pixel, interlace):
    for x, y, dx, dy in ADAM7_PASSES if interlace else ((0, 0, 1, 1),):
        columns = (width - x + dx - 1) // dx
        rows = (height - y + dy - 1) // dy
        if columns > 0 and rows > 0:
            yield (columns * bits_per_pixel + 7) // 8 + 1, rows


def png_valid_pixels(compressed, passes):
    size = sum(stride * rows for stride, rows in passes)
    if size > MAX_PNG_SCAN_BYTES:
        return False
    # 필터 바이트만 확인하며 압축을 풀어 픽셀 전체를 메모리에 쌓지 않는다.
    offsets = (offset for start, stride, rows in pass_offsets(passes) for offset in range(start, start + stride * rows, stride))
    next_filter = next(offsets, size)
    decoder = zlib.decompressobj()
    position = 0
    data = compressed
    while data:
        output = decoder.decompress(data, 64 * 1024)
        if position + len(output) > size or decoder.unused_data:
            return False
        while next_filter < position + len(output):
            if output[next_filter - position] > 4:
                return False
            next_filter = next(offsets, size)
        position += len(output)
        data = decoder.unconsumed_tail
    return decoder.eof and position == size


def pass_offsets(passes):
    position = 0
    for stride, rows in passes:
        yield position, stride, rows
        position += stride * rows


def valid_png(data):
    if not data.startswith(PNG_SIGNATURE):
        return False
    position = len(PNG_SIGNATURE)
    compressed = bytearray()
    passes = None
    color = None
    palette = False
    idat_started = False
    idat_ended = False
    while position + 12 <= len(data):
        length, kind = struct.unpack_from(">I4s", data, position)
        stop = position + 8 + length
        if stop + 4 > len(data) or zlib.crc32(data[position + 4:stop]) != struct.unpack_from(">I", data, stop)[0]:
            return False
        chunk = data[position + 8:stop]
        position = stop + 4
        if passes is None:
            if kind != b"IHDR" or length != 13:
                return False
            width, height, depth, color, compression, filtering, interlace = struct.unpack(">IIBBBBB", chunk)
            if not 0 < width * height <= MAX_IMAGE_PIXELS or depth not in PNG_BIT_DEPTHS.get(color, ()):
                return False
            if compression or filtering or interlace not in (0, 1):
                return False
            passes = list(png_scanlines(width, height, depth * PNG_CHANNELS[color], interlace))
        elif kind == b"PLTE":
            if palette or idat_started or color in (0, 4) or not 0 < length <= 768 or length % 3:
                return False
            if color == 3 and length // 3 > 1 << depth:
                return False
            palette = True
        elif kind == b"IDAT":
            if idat_ended or (color == 3 and not palette):
                return False
            idat_started = True
            compressed.extend(chunk)
        elif kind == b"IEND":
            if length or position != len(data) or not compressed:
                return False
            try:
                return png_valid_pixels(compressed, passes)
            except zlib.error:
                return False
        elif not re.fullmatch(rb"[A-Za-z]{2}[A-Z][A-Za-z]", kind) or kind[:1].isupper():
            return False
        elif idat_started:
            idat_ended = True
    return False


def jpeg_scan_end(data, start):
    position = start
    has_entropy = False
    while position < len(data):
        marker = data.find(b"\xff", position)
        if marker < 0:
            return None
        has_entropy |= marker > position
        end = marker + 1
        while end < len(data) and data[end] == 0xFF:
            end += 1
        if end == len(data):
            return None
        number = data[end]
        if number == 0:
            has_entropy = True
        elif not 0xD0 <= number <= 0xD7:
            return marker if has_entropy else None
        position = end + 1
    return None


def valid_jpeg(data):
    if not data.startswith(b"\xff\xd8"):
        return False
    position = 2
    components = None
    scanned = False
    while position < len(data) and data[position] == 0xFF:
        while position < len(data) and data[position] == 0xFF:
            position += 1
        if position == len(data):
            return False
        marker = data[position]
        position += 1
        if marker == 0xD9:
            return scanned and position == len(data)
        if marker == 0x01:
            continue
        if marker in (0, 0xD8) or 0xD0 <= marker <= 0xD7 or position + 2 > len(data):
            return False
        length = struct.unpack_from(">H", data, position)[0]
        end = position + length
        if length < 2 or end > len(data):
            return False
        if marker in JPEG_FRAME_MARKERS:
            if components is not None or length < 11:
                return False
            precision, height, width, components = struct.unpack_from(">BHHB", data, position + 2)
            if not 0 < width * height <= MAX_IMAGE_PIXELS or not 1 <= components <= 4 or length != 8 + 3 * components:
                return False
            if not 2 <= precision <= 16:
                return False
        elif marker == 0xDA:
            if components is None or length < 8:
                return False
            scan_components = data[position + 2]
            if not 1 <= scan_components <= components or length != 6 + 2 * scan_components:
                return False
            end = jpeg_scan_end(data, end)
            if end is None:
                return False
            scanned = True
        position = end
    return False
