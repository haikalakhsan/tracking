const express = require('express');
const mysql = require('mysql2');
const fs = require('fs');
const path = require('path');

const app = express();
app.use(express.json());

// Izinkan akses CORS & IP lokal
app.use((req, res, next) => {
    res.header('Access-Control-Allow-Origin', '*');
    res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept');
    res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') return res.sendStatus(200);
    next();
});

// 1. Sajikan static file dari folder proyek (kecuali index.html agar header Cache-Control diterapkan di rute '/')
app.use(express.static(__dirname, { index: false }));

// 2. Rute utama
app.get('/', (req, res) => {
    const indexPath = path.join(__dirname, 'index.html');
    if (fs.existsSync(indexPath)) {
        res.setHeader('Cache-Control', 'no-cache');
        res.sendFile(indexPath);
    } else {
        res.status(404).send('File index.html tidak ditemukan di folder proyek!');
    }
});

// Koneksi Database MySQL
const db = mysql.createPool({
    host: 'localhost',
    user: 'root',
    password: '',
    database: 'db_traker_harian',
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    dateStrings: true
});

// =========================================================================
// KONSTANTA VALIDASI & ATURAN BISNIS
// =========================================================================
const LATIHAN_KATEGORI = ['Gym', 'Kardio', 'Peregangan'];
const ASUPAN_WAKTU = ['Makanan Utama', 'Sahur', 'Buka Puasa', 'Puasa Full', 'Cemilan', 'Minuman'];
const ASUPAN_MAKANAN_UTAMA_SET = new Set(['Makanan Utama', 'Sahur', 'Buka Puasa']);
const ASUPAN_PUASA_SET = new Set(['Sahur', 'Buka Puasa', 'Puasa Full']);

let isMaintenanceRunning = false;

// =========================================================================
// HELPER VALIDASI & TANGGAL (WIB)
// =========================================================================
const getTodayWIB = () => {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Jakarta',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(new Date());
    const y = parts.find(p => p.type === 'year').value;
    const m = parts.find(p => p.type === 'month').value;
    const d = parts.find(p => p.type === 'day').value;
    return `${y}-${m}-${d}`;
};

const isValidDateStr = (tanggalStr) => {
    if (typeof tanggalStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(tanggalStr)) return false;
    const [y, m, d] = tanggalStr.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    return (
        dt.getUTCFullYear() === y &&
        dt.getUTCMonth() === m - 1 &&
        dt.getUTCDate() === d
    );
};

const isFutureDate = (tanggalStr) => {
    return tanggalStr > getTodayWIB();
};

const isValidId = (id) => {
    const parsed = Number(id);
    return Number.isInteger(parsed) && parsed > 0;
};

const parseRequiredText = (val) => {
    if (typeof val !== 'string') return null;
    const trimmed = val.trim();
    return trimmed.length > 0 ? trimmed : null;
};

const parseOptionalText = (val) => {
    if (val === undefined || val === null || val === '') return { valid: true, value: null };
    if (typeof val !== 'string') return { valid: false, value: null };
    const trimmed = val.trim();
    return { valid: true, value: trimmed === '' ? null : trimmed };
};

const parseIntMin = (val, min) => {
    if (val === '' || val === undefined || val === null || typeof val === 'boolean') return null;
    const num = Number(val);
    if (!Number.isInteger(num) || num < min) return null;
    return num;
};

const parseNumberMin = (val, min) => {
    if (val === '' || val === undefined || val === null || typeof val === 'boolean') return null;
    const num = Number(val);
    if (!Number.isFinite(num) || num < min) return null;
    return num;
};

const parseTimeHHMM = (val) => {
    if (typeof val !== 'string') return null;
    const match = val.trim().match(/^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/);
    if (!match) return null;
    return `${match[1]}:${match[2]}`;
};

const mergeAndDeduplicateRows = (dataLama, rowsMentah) => {
    const byId = new Map();
    const withoutId = [];

    for (const item of dataLama) {
        if (item && item.id !== undefined && item.id !== null) {
            byId.set(String(item.id), item);
        } else if (item) {
            withoutId.push(item);
        }
    }

    for (const item of rowsMentah) {
        if (item && item.id !== undefined && item.id !== null) {
            byId.set(String(item.id), item);
        } else if (item) {
            withoutId.push(item);
        }
    }

    const combined = Array.from(byId.values()).concat(withoutId);
    combined.sort((a, b) => {
        const tglA = String(a.tanggal || '');
        const tglB = String(b.tanggal || '');
        if (tglA !== tglB) return tglA.localeCompare(tglB);
        return (Number(a.id) || 0) - (Number(b.id) || 0);
    });

    return combined;
};

// =========================================================================
// ROUTE CRUD LATIHAN
// =========================================================================
app.get('/api/latihan', async (req, res) => {
    try {
        const todayStr = getTodayWIB();
        const [rows] = await db.promise().query(
            'SELECT * FROM latihan WHERE tanggal >= DATE_SUB(?, INTERVAL 40 DAY) ORDER BY tanggal DESC, id DESC',
            [todayStr]
        );
        res.json({ success: true, data: rows });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/latihan', async (req, res) => {
    try {
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const { tanggal, kategori, nama_gerakan, set_latihan, repetisi, beban_kg, durasi_menit, catatan } = body;

        if (!isValidDateStr(tanggal)) {
            return res.status(400).json({ error: 'Format tanggal tidak valid (gunakan YYYY-MM-DD).' });
        }
        if (isFutureDate(tanggal)) {
            return res.status(400).json({ error: 'Tanggal tidak boleh di masa depan!' });
        }
        if (!LATIHAN_KATEGORI.includes(kategori)) {
            return res.status(400).json({ error: 'Kategori latihan tidak valid!' });
        }

        const namaGerakanClean = parseRequiredText(nama_gerakan);
        if (!namaGerakanClean) {
            return res.status(400).json({ error: 'Nama gerakan / olahraga wajib diisi!' });
        }

        const catatanRes = parseOptionalText(catatan);
        if (!catatanRes.valid) {
            return res.status(400).json({ error: 'Catatan harus berupa teks.' });
        }

        let setVal = null;
        let repsVal = null;
        let bebanVal = null;
        let durasiVal = null;

        if (kategori === 'Gym') {
            setVal = parseIntMin(set_latihan, 1);
            if (setVal === null) {
                return res.status(400).json({ error: 'Set wajib berupa bilangan bulat minimal 1 untuk kategori Gym.' });
            }
            repsVal = parseIntMin(repetisi, 1);
            if (repsVal === null) {
                return res.status(400).json({ error: 'Repetisi wajib berupa bilangan bulat minimal 1 untuk kategori Gym.' });
            }
            if (beban_kg !== '' && beban_kg !== undefined && beban_kg !== null) {
                bebanVal = parseNumberMin(beban_kg, 0);
                if (bebanVal === null) {
                    return res.status(400).json({ error: 'Beban (kg) harus berupa angka >= 0.' });
                }
            }
        } else if (kategori === 'Kardio') {
            durasiVal = parseIntMin(durasi_menit, 0);
            if (durasiVal === null) {
                return res.status(400).json({ error: 'Durasi (menit) wajib berupa bilangan bulat >= 0 untuk kategori Kardio.' });
            }
        }

        const [result] = await db.promise().query(
            'INSERT INTO latihan (tanggal, kategori, nama_gerakan, set_latihan, repetisi, beban_kg, durasi_menit, catatan) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            [tanggal, kategori, namaGerakanClean, setVal, repsVal, bebanVal, durasiVal, catatanRes.value]
        );
        res.json({ success: true, id: result.insertId });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.delete('/api/latihan/:id', async (req, res) => {
    try {
        if (!isValidId(req.params.id)) return res.status(400).json({ error: 'ID tidak valid!' });
        const [result] = await db.promise().query('DELETE FROM latihan WHERE id = ?', [Number(req.params.id)]);
        if (result.affectedRows === 0) return res.status(404).json({ error: 'Data latihan tidak ditemukan.' });
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// =========================================================================
// ROUTE CRUD ASUPAN
// =========================================================================
app.get('/api/asupan', async (req, res) => {
    try {
        const todayStr = getTodayWIB();
        const [rows] = await db.promise().query(
            'SELECT * FROM asupan WHERE tanggal >= DATE_SUB(?, INTERVAL 40 DAY) ORDER BY tanggal DESC, id DESC',
            [todayStr]
        );
        res.json({ success: true, data: rows });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/asupan', async (req, res) => {
    try {
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const { tanggal, waktu_konsumsi, nama_item, catatan } = body;

        if (!isValidDateStr(tanggal)) {
            return res.status(400).json({ error: 'Format tanggal tidak valid (gunakan YYYY-MM-DD).' });
        }
        if (isFutureDate(tanggal)) {
            return res.status(400).json({ error: 'Tanggal tidak boleh di masa depan!' });
        }
        if (!ASUPAN_WAKTU.includes(waktu_konsumsi)) {
            return res.status(400).json({ error: 'Waktu konsumsi / status asupan tidak valid!' });
        }

        const namaItemClean = parseRequiredText(nama_item);
        if (!namaItemClean) {
            return res.status(400).json({ error: 'Nama makanan / minuman wajib diisi!' });
        }

        const catatanRes = parseOptionalText(catatan);
        if (!catatanRes.valid) {
            return res.status(400).json({ error: 'Catatan harus berupa teks.' });
        }

        const [result] = await db.promise().query(
            'INSERT INTO asupan (tanggal, waktu_konsumsi, nama_item, catatan) VALUES (?, ?, ?, ?)',
            [tanggal, waktu_konsumsi, namaItemClean, catatanRes.value]
        );
        res.json({ success: true, id: result.insertId });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.delete('/api/asupan/:id', async (req, res) => {
    try {
        if (!isValidId(req.params.id)) return res.status(400).json({ error: 'ID tidak valid!' });
        const [result] = await db.promise().query('DELETE FROM asupan WHERE id = ?', [Number(req.params.id)]);
        if (result.affectedRows === 0) return res.status(404).json({ error: 'Data asupan tidak ditemukan.' });
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// =========================================================================
// ROUTE CRUD KEGIATAN
// =========================================================================
app.get('/api/kegiatan', async (req, res) => {
    try {
        const todayStr = getTodayWIB();
        const [rows] = await db.promise().query(
            'SELECT * FROM kegiatan WHERE tanggal >= DATE_SUB(?, INTERVAL 40 DAY) ORDER BY tanggal DESC, waktu_mulai DESC, id DESC',
            [todayStr]
        );
        res.json({ success: true, data: rows });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/kegiatan', async (req, res) => {
    try {
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const { tanggal, nama_kegiatan, waktu_mulai, waktu_selesai, catatan } = body;

        if (!isValidDateStr(tanggal)) {
            return res.status(400).json({ error: 'Format tanggal tidak valid (gunakan YYYY-MM-DD).' });
        }
        if (isFutureDate(tanggal)) {
            return res.status(400).json({ error: 'Tanggal tidak boleh di masa depan!' });
        }

        const namaKegiatanClean = parseRequiredText(nama_kegiatan);
        if (!namaKegiatanClean) {
            return res.status(400).json({ error: 'Nama kegiatan wajib diisi!' });
        }

        const mulaiClean = parseTimeHHMM(waktu_mulai);
        if (!mulaiClean) {
            return res.status(400).json({ error: 'Format waktu mulai tidak valid (gunakan HH:MM).' });
        }

        const selesaiClean = parseTimeHHMM(waktu_selesai);
        if (!selesaiClean) {
            return res.status(400).json({ error: 'Format waktu selesai tidak valid (gunakan HH:MM).' });
        }

        const catatanRes = parseOptionalText(catatan);
        if (!catatanRes.valid) {
            return res.status(400).json({ error: 'Catatan harus berupa teks.' });
        }

        const [result] = await db.promise().query(
            'INSERT INTO kegiatan (tanggal, nama_kegiatan, waktu_mulai, waktu_selesai, catatan) VALUES (?, ?, ?, ?, ?)',
            [tanggal, namaKegiatanClean, mulaiClean, selesaiClean, catatanRes.value]
        );
        res.json({ success: true, id: result.insertId });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.delete('/api/kegiatan/:id', async (req, res) => {
    try {
        if (!isValidId(req.params.id)) return res.status(400).json({ error: 'ID tidak valid!' });
        const [result] = await db.promise().query('DELETE FROM kegiatan WHERE id = ?', [Number(req.params.id)]);
        if (result.affectedRows === 0) return res.status(404).json({ error: 'Data kegiatan tidak ditemukan.' });
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// =========================================================================
// LOGIKA UTAMA MAINTENANCE AUTOMATIC (PER BULAN UTUH > 40 HARI, WIB)
// =========================================================================
async function jalankanMaintenanceLokal() {
    if (isMaintenanceRunning) {
        const busyErr = new Error('Proses maintenance sedang berjalan. Tunggu hingga selesai.');
        busyErr.statusCode = 409;
        throw busyErr;
    }

    isMaintenanceRunning = true;
    const todayStr = getTodayWIB();
    console.log(`[MAINTENANCE] Memeriksa bulan utuh yang sudah lewat > 40 hari (acuan WIB: ${todayStr})...`);

    const connection = await db.promise().getConnection();
    const stagedFiles = [];
    const tempFilesCreated = [];
    let dbCommitted = false;

    try {
        await connection.beginTransaction();

        const folderArsip = path.join(__dirname, 'archives');
        if (!fs.existsSync(folderArsip)) {
            fs.mkdirSync(folderArsip, { recursive: true });
        }

        const tabelList = ['latihan', 'asupan', 'kegiatan'];
        const pendingRekap = {};
        let totalBarisDihapus = 0;

        for (const tabel of tabelList) {
            // Ambil hanya bulan utuh yang hari terakhirnya sudah <= (hari ini WIB - 40 hari)
            const [bulanRows] = await connection.query(`
                SELECT DISTINCT DATE_FORMAT(tanggal, '%Y-%m') AS bulan_tahun
                FROM ${tabel}
                WHERE LAST_DAY(tanggal) <= DATE_SUB(?, INTERVAL 40 DAY)
                ORDER BY bulan_tahun ASC
            `, [todayStr]);

            const bulanList = bulanRows.map(r => r.bulan_tahun).filter(Boolean);
            if (bulanList.length === 0) continue;

            const [rowsBulan] = await connection.query(`
                SELECT *, YEARWEEK(tanggal, 1) AS minggu_val
                FROM ${tabel}
                WHERE DATE_FORMAT(tanggal, '%Y-%m') IN (?)
                ORDER BY tanggal ASC, id ASC
            `, [bulanList]);

            if (rowsBulan.length === 0) continue;

            const rowsByWeek = new Map();
            for (const row of rowsBulan) {
                const { minggu_val, ...cleanRow } = row;
                if (!minggu_val) continue;
                const key = String(minggu_val);
                if (!rowsByWeek.has(key)) rowsByWeek.set(key, []);
                rowsByWeek.get(key).push(cleanRow);
            }

            const idsToAggregate = [];
            const allIdsToDelete = [];
            const monthlyAsupan = {};

            for (const [mingguVal, rowsMentah] of rowsByWeek.entries()) {
                const tahun = mingguVal.substring(0, 4);
                const mingguKe = mingguVal.substring(4).padStart(2, '0');
                const namaFile = `${tabel}_${tahun}_W${mingguKe}.json`;
                const lokasiFile = path.join(folderArsip, namaFile);

                let dataLama = [];
                if (fs.existsSync(lokasiFile)) {
                    try {
                        const parsed = JSON.parse(fs.readFileSync(lokasiFile, 'utf-8'));
                        if (!Array.isArray(parsed)) {
                            throw new Error('Struktur JSON arsip bukan array.');
                        }
                        dataLama = parsed;
                    } catch (parseError) {
                        const corruptName = `${lokasiFile}.corrupt-${Date.now()}`;
                        fs.renameSync(lokasiFile, corruptName);
                        console.warn(`[WARNING] File ${namaFile} corrupt! Di-backup ke ${path.basename(corruptName)}`);
                    }
                }

                const existingIds = new Set(
                    dataLama
                        .filter(item => item && item.id !== undefined && item.id !== null)
                        .map(item => String(item.id))
                );

                const archivedFastingDates = new Set();
                if (tabel === 'asupan') {
                    for (const item of dataLama) {
                        if (item && ASUPAN_PUASA_SET.has(item.waktu_konsumsi)) {
                            archivedFastingDates.add(String(item.tanggal || '').slice(0, 10));
                        }
                    }
                }

                for (const row of rowsMentah) {
                    allIdsToDelete.push(row.id);

                    const rowIdStr = row.id !== undefined && row.id !== null ? String(row.id) : null;
                    const alreadyArchived = rowIdStr !== null && existingIds.has(rowIdStr);
                    if (alreadyArchived) continue;

                    idsToAggregate.push(row.id);

                    if (tabel === 'asupan') {
                        const tgl = String(row.tanggal || '').slice(0, 10);
                        const bln = tgl.slice(0, 7);
                        if (!monthlyAsupan[bln]) {
                            monthlyAsupan[bln] = {
                                jumlah_hari_puasa: 0,
                                total_makanan_utama: 0,
                                countedFastingDates: new Set()
                            };
                        }
                        if (ASUPAN_MAKANAN_UTAMA_SET.has(row.waktu_konsumsi)) {
                            monthlyAsupan[bln].total_makanan_utama += 1;
                        }
                        if (
                            ASUPAN_PUASA_SET.has(row.waktu_konsumsi) &&
                            !archivedFastingDates.has(tgl) &&
                            !monthlyAsupan[bln].countedFastingDates.has(tgl)
                        ) {
                            monthlyAsupan[bln].countedFastingDates.add(tgl);
                            monthlyAsupan[bln].jumlah_hari_puasa += 1;
                        }
                    }
                }

                const dataGabungan = mergeAndDeduplicateRows(dataLama, rowsMentah);
                const tmpPath = `${lokasiFile}.tmp-${process.pid}-${Date.now()}-${stagedFiles.length}`;
                fs.writeFileSync(tmpPath, JSON.stringify(dataGabungan, null, 2), 'utf-8');
                tempFilesCreated.push(tmpPath);

                if (!fs.existsSync(tmpPath) || fs.statSync(tmpPath).size === 0) {
                    throw new Error(`Gagal memverifikasi file sementara arsip: ${namaFile}`);
                }

                stagedFiles.push({ namaFile, tmpPath, lokasiFile });
            }

            pendingRekap[tabel] = { idsToAggregate, allIdsToDelete, monthlyAsupan };
        }

        // Rekap Bulanan Latihan (penjumlahan aman untuk kompatibilitas MariaDB & data parsial lama)
        if (pendingRekap.latihan && pendingRekap.latihan.idsToAggregate.length > 0) {
            await connection.query(`
                INSERT INTO rekap_bulanan_latihan
                (bulan_tahun, gym_total_sesi, gym_total_volume_kg, gym_total_reps, kardio_total_sesi, kardio_total_durasi_menit, peregangan_total_sesi)
                SELECT
                    DATE_FORMAT(tanggal, '%Y-%m') AS bulan_tahun,
                    SUM(CASE WHEN kategori = 'Gym' THEN 1 ELSE 0 END) AS gym_total_sesi,
                    IFNULL(SUM(CASE WHEN kategori = 'Gym' THEN (IFNULL(set_latihan, 1) * IFNULL(repetisi, 1) * IFNULL(beban_kg, 0)) ELSE 0 END), 0) AS gym_total_volume_kg,
                    IFNULL(SUM(CASE WHEN kategori = 'Gym' THEN (IFNULL(set_latihan, 1) * IFNULL(repetisi, 1)) ELSE 0 END), 0) AS gym_total_reps,
                    SUM(CASE WHEN kategori = 'Kardio' THEN 1 ELSE 0 END) AS kardio_total_sesi,
                    IFNULL(SUM(CASE WHEN kategori = 'Kardio' THEN IFNULL(durasi_menit, 0) ELSE 0 END), 0) AS kardio_total_durasi_menit,
                    SUM(CASE WHEN kategori = 'Peregangan' THEN 1 ELSE 0 END) AS peregangan_total_sesi
                FROM latihan
                WHERE id IN (?)
                GROUP BY DATE_FORMAT(tanggal, '%Y-%m')
                ON DUPLICATE KEY UPDATE
                    gym_total_sesi = IFNULL(gym_total_sesi, 0) + VALUES(gym_total_sesi),
                    gym_total_volume_kg = IFNULL(gym_total_volume_kg, 0) + VALUES(gym_total_volume_kg),
                    gym_total_reps = IFNULL(gym_total_reps, 0) + VALUES(gym_total_reps),
                    kardio_total_sesi = IFNULL(kardio_total_sesi, 0) + VALUES(kardio_total_sesi),
                    kardio_total_durasi_menit = IFNULL(kardio_total_durasi_menit, 0) + VALUES(kardio_total_durasi_menit),
                    peregangan_total_sesi = IFNULL(peregangan_total_sesi, 0) + VALUES(peregangan_total_sesi)
            `, [pendingRekap.latihan.idsToAggregate]);
        }

        // Rekap Bulanan Asupan (whitelist eksplisit FIX-03 + anti double-count hari puasa)
        if (pendingRekap.asupan && pendingRekap.asupan.monthlyAsupan) {
            for (const [bulanTahun, stats] of Object.entries(pendingRekap.asupan.monthlyAsupan)) {
                await connection.query(`
                    INSERT INTO rekap_bulanan_asupan (bulan_tahun, jumlah_hari_puasa, total_makanan_utama)
                    VALUES (?, ?, ?)
                    ON DUPLICATE KEY UPDATE
                        jumlah_hari_puasa = IFNULL(jumlah_hari_puasa, 0) + VALUES(jumlah_hari_puasa),
                        total_makanan_utama = IFNULL(total_makanan_utama, 0) + VALUES(total_makanan_utama)
                `, [bulanTahun, stats.jumlah_hari_puasa, stats.total_makanan_utama]);
            }
        }

        // Rekap Bulanan Kegiatan
        if (pendingRekap.kegiatan && pendingRekap.kegiatan.idsToAggregate.length > 0) {
            await connection.query(`
                INSERT INTO rekap_bulanan_kegiatan (bulan_tahun, total_kegiatan, total_jam_produktif)
                SELECT
                    DATE_FORMAT(tanggal, '%Y-%m') AS bulan_tahun,
                    COUNT(*) AS total_kegiatan,
                    IFNULL(SUM(
                        CASE
                            WHEN waktu_selesai < waktu_mulai THEN (TIMESTAMPDIFF(MINUTE, waktu_mulai, waktu_selesai) + 1440)
                            ELSE TIMESTAMPDIFF(MINUTE, waktu_mulai, waktu_selesai)
                        END
                    ) / 60.0, 0) AS total_jam_produktif
                FROM kegiatan
                WHERE id IN (?)
                GROUP BY DATE_FORMAT(tanggal, '%Y-%m')
                ON DUPLICATE KEY UPDATE
                    total_kegiatan = IFNULL(total_kegiatan, 0) + VALUES(total_kegiatan),
                    total_jam_produktif = IFNULL(total_jam_produktif, 0) + VALUES(total_jam_produktif)
            `, [pendingRekap.kegiatan.idsToAggregate]);
        }

        // Purge hanya ID yang sudah ter-stage di file arsip sementara
        for (const tabel of tabelList) {
            if (pendingRekap[tabel] && pendingRekap[tabel].allIdsToDelete.length > 0) {
                const [resDelete] = await connection.query(
                    `DELETE FROM ${tabel} WHERE id IN (?)`,
                    [pendingRekap[tabel].allIdsToDelete]
                );
                totalBarisDihapus += resDelete.affectedRows;
            }
        }

        await connection.commit();
        dbCommitted = true;

        // Commit DB berhasil -> rename atomik semua file .tmp ke file arsip final
        const totalFileDibuat = stagedFiles.length;
        for (const file of stagedFiles) {
            fs.renameSync(file.tmpPath, file.lokasiFile);
        }

        if (totalBarisDihapus > 0) {
            console.log(`[MAINTENANCE SUKSES] ${totalFileDibuat} file arsip diperbarui, ${totalBarisDihapus} baris bulan utuh (> 40 hari) dibersihkan.`);
        } else {
            console.log('[MAINTENANCE] Database masih bersih (belum ada bulan utuh > 40 hari yang perlu dibersihkan).');
        }

        return { success: true, totalFileDibuat, totalBarisDihapus };
    } catch (err) {
        if (!dbCommitted) {
            await connection.rollback();
            for (const tmpPath of tempFilesCreated) {
                try {
                    if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
                } catch (cleanupErr) {
                    console.warn('[WARNING] Gagal menghapus file sementara:', tmpPath, cleanupErr.message);
                }
            }
        } else {
            console.error('[CRITICAL] DB sudah ter-commit, tetapi gagal rename file arsip final. Periksa file .tmp di folder archives/!', err.message);
        }
        console.error('[MAINTENANCE ERROR]', err.message);
        throw err;
    } finally {
        connection.release();
        isMaintenanceRunning = false;
    }
}

app.post('/api/maintenance/run', async (req, res) => {
    try {
        const hasil = await jalankanMaintenanceLokal();
        res.json({ success: true, message: 'Maintenance selesai', ...hasil });
    } catch (err) {
        const status = err.statusCode || 500;
        res.status(status).json({ success: false, error: err.message });
    }
});

// Endpoint Rekap & Arsip Inspector
app.get('/api/rekap/latihan', async (req, res) => {
    try {
        const [rows] = await db.promise().query('SELECT * FROM rekap_bulanan_latihan ORDER BY bulan_tahun DESC');
        res.json({ success: true, data: rows });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.get('/api/rekap/asupan', async (req, res) => {
    try {
        const [rows] = await db.promise().query('SELECT * FROM rekap_bulanan_asupan ORDER BY bulan_tahun DESC');
        res.json({ success: true, data: rows });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.get('/api/rekap/kegiatan', async (req, res) => {
    try {
        const [rows] = await db.promise().query('SELECT * FROM rekap_bulanan_kegiatan ORDER BY bulan_tahun DESC');
        res.json({ success: true, data: rows });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.get('/api/archives/list', (req, res) => {
    const folderArsip = path.join(__dirname, 'archives');
    if (!fs.existsSync(folderArsip)) return res.json({ success: true, files: [] });
    const files = fs.readdirSync(folderArsip).filter(f => f.endsWith('.json')).sort();
    res.json({ success: true, files });
});

app.get('/api/archives/read/:filename', (req, res) => {
    const filename = path.basename(req.params.filename);
    if (!filename.endsWith('.json')) {
        return res.status(400).json({ success: false, error: 'Hanya file .json yang dapat dibaca.' });
    }
    const lokasiFile = path.join(__dirname, 'archives', filename);
    if (!fs.existsSync(lokasiFile)) {
        return res.status(404).json({ success: false, error: 'File arsip tidak ditemukan' });
    }

    try {
        const content = fs.readFileSync(lokasiFile, 'utf-8');
        res.json({ success: true, filename, data: JSON.parse(content) });
    } catch (err) {
        res.status(500).json({ success: false, error: 'Gagal membaca file arsip: ' + err.message });
    }
});

// Jalankan Server Tunggal
const PORT = 3000;
app.listen(PORT, '0.0.0.0', async () => {
    console.log(`Server tracker harian berjalan di http://localhost:${PORT}`);
    try {
        await jalankanMaintenanceLokal();
    } catch (e) {}
});