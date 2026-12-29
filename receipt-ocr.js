import {
    readPrintedCode,
    readThermalField,
    lightTextLabel,
    dateParts,
    amountLabel,
    nameLabel,
    opticalDate,
} from './thermal-print.js';

function compact(text) {
    return text
        .normalize('NFKC')
        .replace(/(?<=\p{Script=Han})\s+(?=\p{Script=Han})/gu, '')
        .trim();
}

function money(text) {
    // Taiwanese thermal printers often leave extra space after the thousands separator.
    const raw = text
        .replace(/\s/g, '')
        .replace(/(?:-?[TAB工上]|-7)$/i, '')
        .replace(/^-|-$/g, '');
    if (!/^(?:\d{1,3}(?:[,.]\d{3})+|\d+)(?:\.\d{1,2})?$/.test(raw)) return null;
    const n = Number(raw.replace(/,(?=\d)/g, '').replace(/\.(?=\d{3}(?:[.,]|$))/g, ''));
    return Number.isFinite(n) ? n : null;
}

function lineField(line, width, left, right) {
    return line.words
        .filter((word) => {
            const center = (word.bbox.x0 + word.bbox.x1) / (2 * width);
            return center >= left && center < right;
        })
        .map((word) => word.text)
        .join(' ')
        .trim();
}

function priceRow(canvas, line) {
    const width = canvas.width;
    const codeField = lineField(line, width, 0, 0.35).replace(/\s/g, '');
    const countField = lineField(line, width, 0.35, 0.51);
    const unitField = lineField(line, width, 0.51, 0.73);
    const totalField = lineField(line, width, 0.73, 1);
    const ocrCode = codeField.match(/(?:^|\D)(\d{6})(?!\d)/)?.[1] || '';
    if (!/\d{3}/.test(codeField) && !/\d{2}/.test(unitField) && !/\d\s*T$/i.test(totalField)) return null;
    const printedQty = readThermalField(canvas, line, 0.35, 0.515, 'number').match(/^(\d+)x$/);
    const count = printedQty || countField.replace(/[Il|]/gi, '1').match(/^(\d+)\s*[x×*]$/i);
    const unitShape = money(readThermalField(canvas, line, 0.515, 0.735, 'number'));
    const unit = money(unitField) ?? unitShape;
    const totalOCR = money(totalField);
    const printed = readThermalField(canvas, line, 0.735, 0.985, 'number');
    const printedAmount = money(printed);
    let amount = totalOCR ?? printedAmount;
    if (unit === null && amount === null) return null;
    if (!count && !(unit !== null && unit === amount && countField && (ocrCode || /\d\s*T$/i.test(totalField))))
        return null;
    let qty = count ? Number(count[1]) : 1;
    if (qty > 1 && amount === unit && /^[1Il|]{2}[Xx]$/.test(countField)) qty = 1;
    if (!qty || qty > 999 || !codeField) return null;
    if (unit !== null && printedAmount === qty * unit && (totalOCR === null || Number.isInteger(totalOCR)))
        amount = printedAmount;
    const code = readPrintedCode(canvas, line) || ocrCode;
    return {
        code,
        qty,
        amount: amount ?? unit * qty,
        credit: /[-−–]/.test(totalField),
        priceConflict: unit !== null && amount !== null && Math.abs(unit * qty - amount) > 0.01,
    };
}

function interpretRows(rows, knownNames) {
    const items = [],
        warnings = new Set();
    let name = '',
        nameUncertain = false,
        coupon = false,
        reference = '';
    for (const row of rows) {
        const text = compact(row.text);
        if (/^(?:總金額|合計|總計|應付金額|SUB\s*TOTAL|TOTAL\b)|T\s*=\s*含稅/i.test(text) && items.length) break;
        if (!row.price) {
            if (/C[O0]U?P[O0]N|[O0]UP[O0]N|回[饋餽饌飲]金|折價券|折扣/i.test(text)) coupon = true;
            const sku = text.match(/[#＃]\s*(\d{6})(?!\d)/);
            if (sku) reference = sku[1];
            name = row.printedName || text;
            nameUncertain = !row.printedName && (row.confidence < 82 || /[|%£]/.test(text));
            continue;
        }
        const { code, qty, amount, credit, priceConflict } = row.price;
        if (coupon || credit) {
            let target = items.at(-1);
            if (reference && reference !== target?.itemCode) {
                const matching = items
                    .slice()
                    .reverse()
                    .find((item) => item.itemCode === reference);
                if (matching) target = matching;
                else if (target && !target.itemCode) target.itemCode = reference;
                else {
                    const near =
                        target?.itemCode && [...reference].filter((c, i) => c !== target.itemCode[i]).length === 1;
                    if (!near) target = null;
                    warnings.add('請核對折價券對應的商品');
                }
            }
            if (target && target.discount + amount <= target.originalPrice) target.discount += amount;
            else warnings.add('有折價金額未能配對，請對照原圖');
        } else {
            const itemName = knownNames.get(code) || name;
            const notes = [];
            if (!code) notes.push('六碼商品代號');
            if (nameUncertain && !knownNames.has(code)) notes.push('品名');
            if (priceConflict) notes.push('數量與金額');
            items.push({
                itemCode: code,
                name: itemName,
                qty,
                originalPrice: amount,
                discount: 0,
                reviewNote: notes.length ? '請核對' + notes.join('、') : '',
            });
        }
        if (priceConflict) warnings.add('單價乘數量與列印小計不同，請核對金額');
        name = '';
        coupon = false;
        reference = '';
    }
    return { items, warnings: [...warnings] };
}

function purchaseDate(lines) {
    for (const line of lines) {
        const iso = line.match(/(?:^|\D)(20\d{2}|\d{3})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})(?!\d)/);
        const us = line.match(/(?:^|\D)(\d{1,2})\s*[/.-]\s*(\d{1,2})\s*[/.-]\s*(20\d{2})(?!\d)/);
        if (!iso && !us) continue;
        const year = iso ? Number(iso[1]) + (iso[1].length === 3 ? 1911 : 0) : Number(us[3]);
        const month = Number(iso ? iso[2] : us[1]);
        const day = Number(iso ? iso[3] : us[2]);
        const date = new Date(year, month - 1, day);
        if (date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day)
            return [year, String(month).padStart(2, '0'), String(day).padStart(2, '0')].join('-');
    }
    return '';
}

export function parseReceipt(reading, stores = [], knownNames = new Map()) {
    const text = typeof reading === 'string' ? reading : reading.text;
    const lines = text
        .normalize('NFKC')
        .split(/\r?\n/)
        .map((line) => line.replace(/(?<=\p{Script=Han})\s+(?=\p{Script=Han})/gu, '').trim())
        .filter(Boolean);
    const number = lines.join('\n').match(/(?:^|[^A-Z\d])([A-Z]{2})[ -]*(\d{8})(?!\d)/im);
    const store =
        stores.find((name) => lines.some((line) => line.includes(name))) ||
        (lines.slice(0, 8).some((line) => /#\s*886\b/.test(line)) ? '中和店' : '');
    const detectedDate = purchaseDate([reading.footerDate || '', ...lines]);
    const today = new Date();
    today.setHours(23, 59, 59, 999);
    const date = detectedDate && new Date(detectedDate + 'T00:00:00') <= today ? detectedDate : '';
    const base = { date, store, invoiceNo: number ? number[1].toUpperCase() + '-' + number[2] : '' };
    if (reading.rows?.some((row) => row.price)) {
        return { ...base, ...interpretRows(reading.rows, knownNames), printedTotal: reading.printedTotal };
    }
    const items = [];
    const metadata =
        /(?:好市多|分店|發票|統編|統一編號|電話|地址|收銀|會員|卡號|載具|稅額|現金|信用卡|找零|交易|COSTCO|MEMBER|CASHIER|CHANGE|PAYMENT|^DATE\b|^TIME\b)/i;
    let pending = '';
    for (const line of lines) {
        if (/^(?:小計|合計|總計|總金額|應付|實付|銷售額|SUB\s*TOTAL\b|TOTAL\b)/i.test(line)) {
            if (items.length) break;
            continue;
        }
        if (metadata.test(line) || purchaseDate([line]) || /^[A-Z]{2}[- ]?\d{8}$/i.test(line)) {
            pending = '';
            continue;
        }
        const amount = line.match(
            /(?:^|\s|[$元]|(?<=\p{Script=Han}))(-?\s*\d[\d,]*(?:\.\d{1,2})?-?)\s*(?:元|[ABT])?$/iu,
        );
        if (!amount) {
            pending = /^#?\d{6}(?:\s+\S.*)?$/.test(line) ? line : '';
            continue;
        }
        const price = Number(amount[1].replace(/[,\s-]/g, ''));
        let description = line
            .slice(0, amount.index)
            .replace(/(?:NT\s*)?\$$/i, '')
            .trim();
        if (pending) {
            if (!/^#?\d{6}\s+\S/.test(description)) description = pending + ' ' + description;
            pending = '';
        }
        if (/(?:折價|折扣|優惠|COUPON|DISCOUNT)/i.test(description) || amount[1].includes('-')) {
            const discountedCode = description.match(/(?:^|\D)(\d{6})(?!\d)/)?.[1];
            const previous =
                discountedCode &&
                items
                    .slice()
                    .reverse()
                    .find((item) => item.itemCode === discountedCode);
            const item = previous || items[items.length - 1];
            if (item && item.discount + price <= item.originalPrice) item.discount += price;
            continue;
        }
        const sku = description.match(/^#?\s*(\d{6})\s*[-:]?\s*(?=[^\d\s])/);
        if (sku) description = description.slice(sku[0].length).trim();
        const quantity = description.match(
            /\s+(?:[x×*]\s*(\d+)|(\d+)\s*[@x×*]\s*\$?\s*[\d,.]+|\d+(?:\.\d+)?\s*[x×*]\s*(\d+))$/i,
        );
        if (quantity) description = description.slice(0, quantity.index).trim();
        if (!description || !/[\p{L}]/u.test(description)) continue;
        items.push({
            itemCode: sku?.[1] || '',
            name: description,
            qty: Number(quantity?.[1] || quantity?.[2] || quantity?.[3] || 1),
            originalPrice: price,
            discount: 0,
        });
    }
    return { ...base, items, warnings: [], printedTotal: null };
}

export async function recognizeReceipt(image, signal, onProgress) {
    let worker;
    let finished = false;
    let fail;
    const failure = new Promise((_, reject) => {
        fail = reject;
    });
    const cancelled = () => fail(new Error('已取消辨識'));
    signal.addEventListener('abort', cancelled, { once: true });
    const timeout = setTimeout(() => fail(new Error('辨識逾時，請檢查網路後重試')), 150000);
    async function read() {
        const { default: engine } = await import(
            'https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/tesseract.esm.min.js'
        );
        if (finished) return;
        const ready = await engine.createWorker('chi_tra+eng', engine.OEM.LSTM_ONLY, {
            workerPath: 'https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/worker.min.js',
            corePath: 'https://cdn.jsdelivr.net/npm/tesseract.js-core@6.0.0',
            errorHandler: fail,
            logger: (update) => {
                if (!finished) onProgress(update);
            },
        });
        if (finished) {
            await ready.terminate();
            return;
        }
        worker = ready;
        await worker.setParameters({
            tessedit_pageseg_mode: engine.PSM.SINGLE_BLOCK,
            preserve_interword_spaces: '1',
        });
        const { data } = await worker.recognize(image, {}, { blocks: true });
        const lines = (data.blocks || []).flatMap((block) => block.paragraphs.flatMap((p) => p.lines));
        const rows = lines.map((line) => ({
            text: line.text.trim(),
            confidence: line.confidence,
            price: priceRow(image, line),
        }));
        for (let i = 1; i < rows.length; i++) {
            if (rows[i].price && !rows[i - 1].price) {
                rows[i - 1].printedName = readThermalField(image, lines[i - 1], 0.065, 0.94, 'name');
            }
        }
        const uncertain = rows
            .map((row, i) => i)
            .filter(
                (i) =>
                    rows[i + 1]?.price &&
                    !rows[i + 1].price.credit &&
                    !rows[i].price &&
                    !rows[i].printedName &&
                    (rows[i].confidence < 87 || /[%|£]/.test(rows[i].text)),
            );
        if (uncertain.length) {
            await worker.reinitialize('chi_tra', engine.OEM.LSTM_ONLY);
            await worker.setParameters({ tessedit_pageseg_mode: engine.PSM.SINGLE_LINE });
            for (const i of uncertain) {
                const label = nameLabel(image, lines[i]);
                if (!label) continue;
                const { data: retry } = await worker.recognize(label);
                const name = compact(retry.text);
                if (name && retry.confidence > rows[i].confidence && /[\p{L}]/u.test(name)) {
                    rows[i].text = name;
                    rows[i].confidence = retry.confidence;
                }
            }
        }
        let footerDate = '',
            printedTotal = null;
        if (rows.some((row) => row.price)) {
            const dateLine = lines.findLast((line) => /\d{1,2}:\d{2}/.test(line.text));
            const totalLine = lines.find(
                (line) => /總金額|合計|總計|TOTAL\b/i.test(compact(line.text)) && !/SUB/i.test(line.text),
            );
            if (dateLine || totalLine) await worker.reinitialize('eng', engine.OEM.LSTM_ONLY);
            await worker.setParameters({
                tessedit_pageseg_mode: engine.PSM.SINGLE_LINE,
                tessedit_char_whitelist: '0123456789/.,-',
            });
            if (dateLine && !purchaseDate([dateLine.text])) {
                const time = dateLine.words.find((w) => /\d:\d/.test(w.text));
                const crop = lightTextLabel(image, dateLine, 0, time?.bbox.x0 || image.width * 0.47);
                if (crop) {
                    footerDate = opticalDate(crop) || (await worker.recognize(crop)).data.text.trim();
                    if (!purchaseDate([footerDate])) {
                        const parts = dateParts(crop);
                        if (parts) {
                            const reading = footerDate
                                .replace(/\s/g, '')
                                .match(/^(\d{2})[\/17](\d{2})[\/17](20\d{2})$/);
                            if (reading) footerDate = reading.slice(1).join('/');
                            else {
                                const digits = [];
                                for (const field of parts)
                                    digits.push((await worker.recognize(field)).data.text.trim());
                                footerDate = /^\d{2},\d{2},20\d{2}$/.test(digits.join(','))
                                    ? digits.join('/')
                                    : '';
                            }
                        }
                    }
                }
            }
            if (totalLine) {
                const plain = totalLine.text.match(/(?:\s|\))([\d][\d,.]*)\s*$/);
                printedTotal = plain ? money(plain[1]) : null;
                if (printedTotal === null) {
                    const crop = lightTextLabel(image, totalLine, image.width * 0.48, image.width);
                    if (crop) printedTotal = money((await worker.recognize(amountLabel(crop))).data.text);
                }
            }
        }
        return { text: data.text.trim(), rows, footerDate, printedTotal };
    }
    try {
        return await Promise.race([read(), failure]);
    } finally {
        finished = true;
        clearTimeout(timeout);
        signal.removeEventListener('abort', cancelled);
        if (worker) await worker.terminate();
    }
}
