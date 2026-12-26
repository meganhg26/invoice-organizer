function receiptDate(lines) {
    for (const line of lines) {
        const match = line.match(/(?:^|\D)(20\d{2}|\d{3})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})(?!\d)/);
        if (!match) continue;
        const year = Number(match[1]) + (match[1].length === 3 ? 1911 : 0);
        const month = Number(match[2]);
        const day = Number(match[3]);
        const date = new Date(year, month - 1, day);
        if (date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day) {
            return [year, match[2].padStart(2, '0'), match[3].padStart(2, '0')].join('-');
        }
    }
    return '';
}

export function parseReceipt(text, stores = []) {
    const lines = text.normalize('NFKC').split(/\r?\n/)
        .map(line => line.replace(/(?<=\p{Script=Han})\s+(?=\p{Script=Han})/gu, '').trim())
        .filter(Boolean);
    const number = lines.join('\n').match(/(?:^|[^A-Z\d])([A-Z]{2})[ -]*(\d{8})(?!\d)/im);
    const store = stores.find(name => lines.some(line => line.includes(name)));
    const items = [];
    const metadata = /(?:好市多|分店|發票|統編|統一編號|電話|地址|收銀|會員|卡號|載具|稅額|現金|信用卡|找零|交易|COSTCO|MEMBER|CASHIER|CHANGE|PAYMENT|^DATE\b|^TIME\b)/i;
    let pending = '';
    for (const line of lines) {
        if (/^(?:小計|合計|總計|總金額|應付|實付|銷售額|SUB\s*TOTAL\b|TOTAL\b)/i.test(line)) {
            if (items.length) break;
            continue;
        }
        if (metadata.test(line) || receiptDate([line]) || /^[A-Z]{2}[- ]?\d{8}$/i.test(line)) {
            pending = '';
            continue;
        }
        const amount = line.match(/(?:^|\s|[$元]|(?<=\p{Script=Han}))(-?\s*\d[\d,]*(?:\.\d{1,2})?-?)\s*(?:元|[ABT])?$/iu);
        if (!amount) {
            pending = /^#?\d{4,8}(?:\s+\S.*)?$/.test(line) ? line : '';
            continue;
        }
        const price = Number(amount[1].replace(/[,\s-]/g, ''));
        let description = line.slice(0, amount.index).replace(/(?:NT\s*)?\$$/i, '').trim();
        if (pending) {
            if (!/^#?\d{4,8}\s+\S/.test(description)) description = pending + ' ' + description;
            pending = '';
        }
        if (/(?:折價|折扣|優惠|COUPON|DISCOUNT)/i.test(description) || amount[1].includes('-')) {
            const discountedCode = description.match(/(?:^|\D)(\d{4,8})(?!\d)/)?.[1];
            const previous = discountedCode && items.slice().reverse().find(item => item.itemCode === discountedCode);
            const item = previous || items[items.length - 1];
            if (item && item.discount + price <= item.originalPrice) item.discount += price;
            continue;
        }
        const sku = description.match(/^#?\s*(\d{4,8})\s*[-:]?\s*(?=[^\d\s])/);
        if (sku) description = description.slice(sku[0].length).trim();
        const quantity = description.match(/\s+(?:[x×*]\s*(\d+)|(\d+)\s*[@x×*]\s*\$?\s*[\d,.]+|\d+(?:\.\d+)?\s*[x×*]\s*(\d+))$/i);
        if (quantity) description = description.slice(0, quantity.index).trim();
        if (!description || !/[\p{L}]/u.test(description)) continue;
        items.push({ itemCode: sku?.[1] || '', name: description, qty: Number(quantity?.[1] || quantity?.[2] || quantity?.[3] || 1), originalPrice: price, discount: 0 });
    }
    return { date: receiptDate(lines), invoiceNo: number ? number[1].toUpperCase() + '-' + number[2] : '', store: store || '', items };
}

export async function recognizeReceipt(image, signal, onProgress) {
    let worker;
    let finished = false;
    let fail;
    const failure = new Promise((_, reject) => { fail = reject; });
    const cancelled = () => fail(new Error('已取消辨識'));
    signal.addEventListener('abort', cancelled, { once: true });
    const timeout = setTimeout(() => fail(new Error('辨識逾時，請檢查網路後重試')), 150000);
    async function read() {
        const { default: engine } = await import('https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/tesseract.esm.min.js');
        if (finished) return;
        const ready = await engine.createWorker('chi_tra+eng', engine.OEM.LSTM_ONLY, {
            workerPath: 'https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/worker.min.js',
            corePath: 'https://cdn.jsdelivr.net/npm/tesseract.js-core@6.0.0',
            errorHandler: fail,
            logger: update => { if (!finished) onProgress(update); }
        });
        if (finished) { await ready.terminate(); return; }
        worker = ready;
        await worker.setParameters({ tessedit_pageseg_mode: engine.PSM.SINGLE_BLOCK, preserve_interword_spaces: '1' });
        const { data } = await worker.recognize(image);
        return data.text.trim();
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
