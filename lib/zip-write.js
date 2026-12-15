// lib/zip-write.js — 纯函数：条目数组 → ZIP 字节（docx / epub 导出的写侧）。
//
// 存在的理由：`lib/docx.js` 只有**读**（导入 Word 稿），导出补齐 docx/epub 需要写侧。
// 不引第三方依赖（插件只允许 node 内置模块；README 的「零依赖」是承诺），所以按 ZIP
// 规格手写。刻意只做 STORED（不压缩）：
//   · EPUB 规范要求 `mimetype` 条目**不压缩且排第一**——全 STORED 天然满足；
//   · docx 对压缩方法没有要求；
//   · 写作稿是几百 KB 级文本，压缩带来的收益不足以换一份 inflate 实现与它的一堆边界。
// 不支持 zip64（单条目/总量 < 4GB，一本书的正文撞不到）。
//
// 与 lib/docx.js 的分工：那边读、这边写；两侧都用 CRC32 与中央目录口径，可以互相喂。

/** CRC32 查表（IEEE 802.3）。 */
const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i += 1) {
        let c = i;
        for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        table[i] = c >>> 0;
    }
    return table;
})();

function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

/** MS-DOS 日期时间（ZIP 头用；不取钟——由调用方传 date，纯函数纪律）。 */
function dosDateTime(date) {
    const d = date instanceof Date ? date : new Date(0);
    const year = Math.max(1980, d.getFullYear());
    return {
        time: ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | ((Math.floor(d.getSeconds() / 2)) & 0x1f),
        date: (((year - 1980) & 0x7f) << 9) | (((d.getMonth() + 1) & 0x0f) << 5) | (d.getDate() & 0x1f),
    };
}

/**
 * 打包成 ZIP。
 * @param {{name: string, data: string|Uint8Array}[]} entries 条目（**按给定顺序**写入；
 *   epub 的 mimetype 必须排第一，所以顺序由调用方负责，本函数不重排）
 * @param {Date} [date] 条目时间戳（缺省 1980-01-01，保证同样输入→同样字节，可做快照测试）
 * @returns {Buffer}
 */
export function buildZip(entries, date = new Date(0)) {
    if (!Array.isArray(entries) || entries.length === 0) throw new Error('buildZip 需要至少一个条目');
    const { time, date: dosDate } = dosDateTime(date);
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const entry of entries) {
        const name = String(entry?.name ?? '');
        if (name === '') throw new Error('buildZip 条目名不能为空');
        const nameBuf = Buffer.from(name, 'utf8');
        const data = Buffer.isBuffer(entry.data)
            ? entry.data
            : (entry.data instanceof Uint8Array ? Buffer.from(entry.data) : Buffer.from(String(entry.data ?? ''), 'utf8'));
        const crc = crc32(data);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);          // version needed
        local.writeUInt16LE(0x0800, 6);      // flags：UTF-8 文件名
        local.writeUInt16LE(0, 8);           // method：0 = STORED
        local.writeUInt16LE(time, 10);
        local.writeUInt16LE(dosDate, 12);
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(data.length, 18);
        local.writeUInt32LE(data.length, 22);
        local.writeUInt16LE(nameBuf.length, 26);
        local.writeUInt16LE(0, 28);          // extra len
        locals.push(local, nameBuf, data);

        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);        // version made by
        central.writeUInt16LE(20, 6);        // version needed
        central.writeUInt16LE(0x0800, 8);
        central.writeUInt16LE(0, 10);
        central.writeUInt16LE(time, 12);
        central.writeUInt16LE(dosDate, 14);
        central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(data.length, 20);
        central.writeUInt32LE(data.length, 24);
        central.writeUInt16LE(nameBuf.length, 28);
        central.writeUInt16LE(0, 30);        // extra
        central.writeUInt16LE(0, 32);        // comment
        central.writeUInt16LE(0, 34);        // disk start
        central.writeUInt16LE(0, 36);        // internal attrs
        central.writeUInt32LE(0, 38);        // external attrs
        central.writeUInt32LE(offset, 42);
        centrals.push(central, nameBuf);

        offset += 30 + nameBuf.length + data.length;
    }
    const centralBuf = Buffer.concat(centrals);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(centralBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20);
    return Buffer.concat([...locals, centralBuf, eocd]);
}
