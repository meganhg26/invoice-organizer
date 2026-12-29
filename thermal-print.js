import { glyphs, reversedDigits } from './thermal-glyphs.js';

const unpack = (data) =>
    Object.entries(data).map(([char, [aspect, hex]]) => ({
        char,
        aspect,
        mask: Uint8Array.from(
            [...hex].flatMap((digit) => parseInt(digit, 16).toString(2).padStart(4, '0').split('').map(Number)),
        ),
    }));
const templates = unpack(glyphs);
const dateTemplates = unpack({
    ...Object.fromEntries(Object.entries(glyphs).filter(([c]) => /^[0-9]$/.test(c))),
    ...reversedDigits,
});
const numberTemplates = templates.filter((t) => /^[0-9xT]$/.test(t.char));

function median(values) {
    values.sort((a, b) => a - b);
    return values[Math.floor(values.length / 2)];
}

function canvasOf(width, height) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
}

function textSlope(image, left, right) {
    const w = 220,
        h = Math.round(Math.min(650, (w * image.height) / ((image.width * (right - left)) / 256)));
    if (h < 55) return 0;
    const probe = canvasOf(w, h),
        ctx = probe.getContext('2d');
    const bandWidth = (image.width * (right - left)) / 256;
    ctx.drawImage(image, (image.width * left) / 256, 0, bandWidth, image.height, 0, 0, w, h);
    const pixels = ctx.getImageData(0, 0, w, h).data,
        points = [];
    for (let y = Math.floor(h * 0.13); y < h * 0.9; y++)
        for (let x = 18; x < w - 18; x++) {
            const i = 4 * (y * w + x);
            const ink = pixels[i];
            if (ink < 145 && Math.max(pixels[i - w * 4 * 3], pixels[i + w * 4 * 3]) - ink > 45)
                points.push([x, y]);
        }
    if (points.length < 180) return 0;
    let best = 0,
        bestScore = 0,
        straight = 0;
    for (let step = -32; step <= 32; step++) {
        const angle = (step * Math.PI) / 720;
        const slope = (Math.tan(angle) * h * bandWidth) / (w * image.height);
        const bins = new Uint16Array(h + 80);
        for (const [x, y] of points) bins[Math.round(y - (x - w / 2) * slope) + 40]++;
        let score = 0;
        for (let i = 1; i < bins.length; i++) score += (bins[i] - bins[i - 1]) ** 2;
        if (!step) straight = score;
        if (score > bestScore) {
            bestScore = score;
            best = angle;
        }
    }
    return Math.abs(best) >= Math.PI / 180 && bestScore > straight * 1.28 ? best : 0;
}

export function rotatedImage(image, angle) {
    const c = Math.abs(Math.cos(angle)),
        s = Math.abs(Math.sin(angle));
    const w = c * image.width + s * image.height,
        h = s * image.width + c * image.height;
    const scale = Math.min(1, 4100 / Math.max(w, h), Math.sqrt(10500000 / (w * h)));
    const out = canvasOf(Math.round(w * scale), Math.round(h * scale)),
        ctx = out.getContext('2d');
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.translate(out.width / 2, out.height / 2);
    ctx.rotate(angle);
    ctx.drawImage(
        image,
        (-image.width * scale) / 2,
        (-image.height * scale) / 2,
        image.width * scale,
        image.height * scale,
    );
    return out;
}

function improveFadedPrint(canvas) {
    const ctx = canvas.getContext('2d');
    const preview = canvasOf(100, 160),
        probe = preview.getContext('2d');
    // Point sampling retains the darkest character strokes when estimating paper contrast.
    probe.imageSmoothingEnabled = false;
    probe.drawImage(
        canvas,
        canvas.width * 0.12,
        canvas.height * 0.12,
        canvas.width * 0.76,
        canvas.height * 0.76,
        0,
        0,
        100,
        160,
    );
    const pixels = probe.getImageData(0, 0, 100, 160).data,
        values = [];
    for (let i = 0; i < pixels.length; i += 4) values.push(pixels[i]);
    values.sort((a, b) => a - b);
    const black = values[Math.floor(values.length * 0.01)],
        white = values[Math.floor(values.length * 0.8)];
    if (white - black >= 151 || white - black < 35) return;
    const lut = Uint8ClampedArray.from({ length: 256 }, (_, i) => 30 + ((i - black) * 188) / (white - black));
    const frame = ctx.getImageData(0, 0, canvas.width, canvas.height);
    for (let i = 0; i < frame.data.length; i += 4) {
        for (let c = 0; c < 3; c++) frame.data[i + c] = lut[frame.data[i + c]];
    }
    ctx.putImageData(frame, 0, 0);
}

// Vertical changes in median brightness locate a light paper strip against a darker counter.
export function receiptCanvas(image, straighten = true) {
    const thumb = canvasOf(256, 96);
    const probe = thumb.getContext('2d', { willReadFrequently: true });
    probe.drawImage(image, 0, 0, thumb.width, thumb.height);
    const pixels = probe.getImageData(0, 0, 256, 96).data;
    const profile = Array.from({ length: 256 }, (_, x) =>
        median(
            Array.from({ length: 78 }, (_, y) => {
                const i = 4 * ((y + 9) * 256 + x);
                return (pixels[i] + pixels[i + 1] + pixels[i + 2]) / 3;
            }),
        ),
    );
    let left = 0,
        right = 256,
        rise = 20,
        fall = 20;
    for (let x = 4; x < 252; x++) {
        const step = profile[x + 3] - profile[x - 3];
        if (x < 128 && step > rise) {
            rise = step;
            left = x;
        }
        if (x > 128 && -step > fall) {
            fall = -step;
            right = x;
        }
    }
    if (right - left < 54 || !left || right === 256) {
        left = 0;
        right = 256;
    } else {
        left += 1.5;
        right -= 1.5;
    }
    if (straighten) {
        const tilt = textSlope(image, left, right);
        if (tilt) return receiptCanvas(rotatedImage(image, -tilt), false);
    }
    const x = (image.width * left) / 256;
    const width = (image.width * (right - left)) / 256;
    const scale = Math.min(1, 3200 / Math.max(width, image.height), Math.sqrt(6500000 / (width * image.height)));
    const canvas = canvasOf(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(image.height * scale)));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, x, 0, width, image.height, 0, 0, canvas.width, canvas.height);
    improveFadedPrint(canvas);
    return canvas;
}

function grayStrip(canvas, x0, y0, x1, y1) {
    const left = Math.max(0, Math.floor(x0));
    const top = Math.max(0, Math.floor(y0));
    const width = Math.min(canvas.width, Math.ceil(x1)) - left;
    const height = Math.min(canvas.height, Math.ceil(y1)) - top;
    if (width <= 1 || height <= 1) return null;
    const data = canvas.getContext('2d').getImageData(left, top, width, height).data;
    const gray = new Uint8Array(width * height);
    for (let i = 0; i < gray.length; i++)
        gray[i] = Math.max(data[4 * i], (data[4 * i] * 3 + data[4 * i + 1] * 6 + data[4 * i + 2]) / 10);
    return { gray, width, height };
}

function rankGlyph(strip, left, right, threshold, alphabet) {
    const { gray, width, height } = strip;
    let top = height,
        bottom = -1;
    for (let y = 0; y < height; y++) {
        for (let x = left; x < right; x++)
            if (gray[y * width + x] < threshold) {
                top = Math.min(top, y);
                bottom = y;
                break;
            }
    }
    if (bottom < top) return null;
    const w = right - left,
        h = bottom - top + 1;
    const bits = new Uint8Array(360);
    // Average the ink in each cell of the same 18 × 20 grid used to fit the templates.
    for (let by = 0; by < 20; by++)
        for (let bx = 0; bx < 18; bx++) {
            const x0 = left + Math.round((bx * w) / 18),
                x1 = Math.min(right, Math.max(x0 + 1, left + Math.round(((bx + 1) * w) / 18)));
            const y0 = top + Math.round((by * h) / 20),
                y1 = Math.min(bottom + 1, Math.max(y0 + 1, top + Math.round(((by + 1) * h) / 20)));
            let ink = 0;
            for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (gray[y * width + x] < threshold) ink++;
            bits[by * 18 + bx] = Number(ink > 0 && ink * 2 >= (x1 - x0) * (y1 - y0));
        }
    let best = null,
        second = 1;
    for (const entry of alphabet) {
        const ratio = Math.abs(Math.log(w / h / entry.aspect));
        if (ratio > 0.53) continue;
        let distance = 0;
        for (let i = 0; i < bits.length; i++) distance += bits[i] ^ entry.mask[i];
        const score = distance / bits.length + 0.15 * ratio;
        if (!best || score < best.score) {
            second = best?.score ?? 1;
            best = { char: entry.char, score };
        } else if (score < second) second = score;
    }
    if (!best || best.score > 0.23 || second - best.score < 0.018) return null;
    return best;
}

// Splashes and check marks occasionally enlarge an OCR box across neighboring rows.
function textBand(canvas, line, kind) {
    const { y0, y1 } = line.bbox;
    const probe = grayStrip(canvas, canvas.width * (kind === 'name' ? 0.13 : 0.54), y0, canvas.width * 0.72, y1);
    if (!probe) return line.bbox;
    const bands = [];
    let active = null;
    for (let y = 0; y < probe.height; y++) {
        let ink = 0;
        for (let x = 0; x < probe.width; x += 2) if (probe.gray[y * probe.width + x] < 130) ink++;
        if (ink < probe.width * 0.012) continue;
        if (!active || y - active.last > Math.max(2, probe.height * 0.075)) {
            active = { first: y, last: y, ink: 0 };
            bands.push(active);
        }
        active.last = y;
        active.ink += ink;
    }
    const best = bands.sort((a, b) => b.ink - a.ink)[0];
    return best ? { y0: y0 + best.first, y1: y0 + best.last + 1 } : line.bbox;
}

export function readThermalField(canvas, line, x0, x1, kind) {
    const band = textBand(canvas, line, kind);
    if (kind === 'name') return decodeField(canvas, band, x0, x1, kind);
    return decodeField(canvas, line.bbox, x0, x1, kind) || decodeField(canvas, band, x0, x1, kind);
}

function decodeField(canvas, box, x0, x1, kind) {
    const { y0, y1 } = box;
    const lineHeight = y1 - y0;
    const strip = grayStrip(
        canvas,
        canvas.width * x0,
        y0 - lineHeight * 0.12,
        canvas.width * x1,
        y1 + lineHeight * 0.12,
    );
    if (!strip) return '';
    const { width, height, gray } = strip;
    const samples = [];
    for (let i = 0; i < gray.length; i += 9) samples.push(gray[i]);
    samples.sort((a, b) => a - b);
    const cutoff = samples[Math.floor(samples.length * 0.75)] - 65;
    const runs = [];
    let start = -1;
    for (let x = 0; x <= width; x++) {
        let ink = 0;
        if (x < width) for (let y = 0; y < height; y++) if (gray[y * width + x] < cutoff) ink++;
        if (ink > Math.max(1, lineHeight * 0.06)) {
            if (start < 0) start = x;
        } else if (start >= 0) {
            let minY = height,
                maxY = -1;
            for (let y = 0; y < height; y++)
                for (let col = start; col < x; col++)
                    if (gray[y * width + col] < cutoff) {
                        minY = Math.min(minY, y);
                        maxY = Math.max(maxY, y);
                        break;
                    }
            // Short ink marks in numeric fields are thousands separators, hyphens or dirt.
            if (maxY - minY > lineHeight * (kind === 'name' ? 0.18 : 0.4)) runs.push({ left: start, right: x });
            start = -1;
        }
    }
    if (kind === 'name' && runs.length > 2) {
        // Ignore distant single marks in a different column.
        if (runs[1].left - runs[0].right > lineHeight * 1.35) runs.shift();
        if (runs.at(-1).left - runs.at(-2).right > lineHeight * 1.35) runs.pop();
    }
    const alphabet = kind === 'name' ? templates : numberTemplates;
    let output = '';
    for (let i = 0; i < runs.length; i++) {
        const first = runs[i];
        let best = null;
        for (let j = i; j < Math.min(runs.length, i + 5); j++) {
            if (
                j > i &&
                (kind !== 'name' ||
                    runs[j].left - runs[j - 1].right > lineHeight * 0.22 ||
                    runs[j].right - first.left > lineHeight * 1.35)
            )
                break;
            const match = rankGlyph(strip, first.left, runs[j].right, cutoff, alphabet);
            if (match && (!best || match.score < best.score)) best = { ...match, end: j };
        }
        if (!best) {
            // Thin, distant strokes are often the pen check beside the price column.
            if (
                kind === 'name' &&
                output.length >= 3 &&
                i > 0 &&
                first.left - runs[i - 1].right > lineHeight * 1.5 &&
                runs.slice(i).every((run) => run.right - run.left < lineHeight * 0.1)
            )
                break;
            return '';
        }
        output += best.char;
        i = best.end;
    }
    return output;
}

export function readPrintedCode(canvas, line) {
    const code = readThermalField(canvas, line, 0.065, 0.34, 'number');
    return /^\d{6}$/.test(code) ? code : '';
}

// Find a dark label in a single OCR line and reverse its white-on-black text.
export function lightTextLabel(canvas, line, x0, x1) {
    const h = line.bbox.y1 - line.bbox.y0;
    const strip = grayStrip(canvas, x0, line.bbox.y0 - h * 0.3, x1, line.bbox.y1 + h * 0.3);
    if (!strip) return null;
    const { width, height, gray } = strip;
    const ink = new Uint16Array(width);
    for (let i = 0; i < gray.length; i++) if (gray[i] < 123) ink[i % width]++;
    let longest = null,
        start = 0,
        last = -1000;
    for (let x = 0; x < width; x++) {
        if (ink[x] < h * 0.3) continue;
        if (x - last > h * 0.32) start = x;
        last = x;
        if (!longest || x - start > longest[1] - longest[0]) longest = [start, x];
    }
    if (!longest || longest[1] - longest[0] < h * 2.4) return null;
    const [left, right] = longest;
    const rows = [];
    for (let y = 0; y < height; y++) {
        let n = 0;
        for (let x = left; x <= right; x++) if (gray[y * width + x] < 123) n++;
        if (n > (right - left) * 0.38) rows.push(y);
    }
    if (rows.length < h * 0.45) return null;
    const top = rows[0] + 1,
        bottom = rows.at(-1) - 1;
    if (bottom <= top) return null;
    const result = canvasOf(right - left + 20, bottom - top + 21);
    const ctx = result.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, result.width, result.height);
    const data = ctx.getImageData(0, 0, result.width, result.height);
    for (let y = top; y <= bottom; y++)
        for (let x = left + 1; x < right; x++) {
            const i = 4 * ((y - top + 10) * result.width + x - left + 10);
            const value = Math.min(255, Math.max(0, (170 - gray[y * width + x]) * 2.7));
            data.data[i] = data.data[i + 1] = data.data[i + 2] = value;
        }
    ctx.putImageData(data, 0, 0);
    return result;
}

function inkColumns(canvas) {
    const strip = grayStrip(canvas, 0, canvas.height * 0.24, canvas.width, canvas.height * 0.76);
    if (!strip) return [];
    const { width, height, gray } = strip;
    const spans = [];
    let current = null;
    for (let x = 0; x < width; x++) {
        let ink = 0,
            top = 0,
            bottom = 0;
        for (let y = 0; y < height; y++)
            if (gray[y * width + x] < 135) {
                ink++;
                if (y < height * 0.3) top++;
                if (y > height * 0.7) bottom++;
            }
        if (ink <= height * 0.1) continue;
        if (!current || x - current.last > Math.max(2, Math.round(height * 0.11))) {
            current = { first: x, last: x, topX: 0, bottomX: 0, top: 0, bottom: 0 };
            spans.push(current);
        }
        current.last = x;
        current.topX += x * top;
        current.bottomX += x * bottom;
        current.top += top;
        current.bottom += bottom;
    }
    return spans;
}

function labelSlice(canvas, left, right) {
    const width = right - left + 1;
    const crop = canvasOf(width + 20, canvas.height);
    const ctx = crop.getContext('2d');
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, crop.width, crop.height);
    ctx.drawImage(canvas, left, 0, width, canvas.height, 10, 0, width, canvas.height);
    return crop;
}

export function dateParts(label) {
    const spans = inkColumns(label);
    if (spans.length !== 10) return null;
    const slash = (s) => s.top && s.bottom && s.topX / s.top - s.bottomX / s.bottom > label.height * 0.085;
    if (!slash(spans[2]) || !slash(spans[5])) return null;
    return [
        [0, 1],
        [3, 4],
        [6, 9],
    ].map(([a, b]) => labelSlice(label, spans[a].first - 1, spans[b].last + 1));
}

export function opticalDate(label) {
    if (!dateParts(label)) return '';
    const strip = grayStrip(label, 0, 11, label.width, label.height - 11);
    if (!strip) return '';
    const chars = inkColumns(label)
        .map((span, i) => {
            if (i === 2 || i === 5) return '/';
            const digit = rankGlyph(strip, span.first, span.last + 1, 135, dateTemplates);
            return digit && digit.score < 0.18 ? digit.char : '?';
        })
        .join('');
    return chars.includes('?') ? '' : chars;
}

export function amountLabel(label) {
    const spans = inkColumns(label);
    let first = 0;
    for (let i = 1; i < spans.length; i++) {
        if (spans[i].first - spans[i - 1].last > label.height * 0.75) first = i;
    }
    return spans.length ? labelSlice(label, spans[first].first - 1, spans.at(-1).last + 1) : label;
}

export function nameLabel(canvas, line) {
    const band = textBand(canvas, line, 'name');
    const height = band.y1 - band.y0;
    const strip = grayStrip(canvas, canvas.width * 0.035, band.y0 - 2, canvas.width * 0.96, band.y1 + 2);
    if (!strip || height < 5) return null;
    const out = canvasOf(strip.width + 20, strip.height + 20),
        ctx = out.getContext('2d');
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, out.width, out.height);
    const data = ctx.createImageData(strip.width, strip.height);
    for (let i = 0; i < strip.gray.length; i++) {
        const ink = Math.min(255, Math.max(0, (strip.gray[i] - 45) * 1.65));
        data.data[4 * i] = data.data[4 * i + 1] = data.data[4 * i + 2] = ink;
        data.data[4 * i + 3] = 255;
    }
    ctx.putImageData(data, 10, 10);
    return out;
}
