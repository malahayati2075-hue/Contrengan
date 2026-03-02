require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { google } = require('googleapis');
const path = require('path'); // Untuk mengakses folder public
const PDFDocument = require('pdfkit');

const app = express();
app.use(cors());
app.use(express.json());

// =========================
// SERVE FRONTEND (AGAR BISA DIAKSES ONLINE)
// =========================
// Agar file di folder 'public' (html/css/js) bisa dibaca oleh browser
app.use(express.static(path.join(__dirname, 'public')));

// =========================
// GOOGLE SHEETS AUTH
// =========================
let auth;
// Logika: Jika ada ENV 'GOOGLE_CREDENTIALS' (di Render), pakai itu.
// Jika tidak ada (di PC Lokal), pakai file 'credentials.json'.
if (process.env.GOOGLE_CREDENTIALS) {
  try {
    const credentials = JSON.parse(process.env.GOOGLE_CREDENTIALS);
    auth = new google.auth.GoogleAuth({
      credentials,
      scopes: ['https://www.googleapis.com/auth/spreadsheets'],
    });
  } catch (e) {
    console.error("Error parsing GOOGLE_CREDENTIALS", e);
  }
} else {
  // Mode Lokal
  auth = new google.auth.GoogleAuth({
    keyFile: process.env.GOOGLE_APPLICATION_CREDENTIALS || 'credentials.json',
    scopes: ['https://www.googleapis.com/auth/spreadsheets'],
  });
}
const sheets = google.sheets({ version: 'v4', auth });

// =========================
// HELPER TANGGAL
// =========================
function normalizeDate(dateStr) {
  if (!dateStr) return '';
  // Jika sudah YYYY-MM-DD
  if (dateStr.match(/^\d{4}-\d{2}-\d{2}$/)) return dateStr;
  // Jika DD-MM-YYYY (Settingan Sheet Anda)
  if (dateStr.includes('-')) {
    const parts = dateStr.split('-');
    if (parts.length === 3 && parts[2].length === 4) {
       const day = parts[0].padStart(2, '0');
       const month = parts[1].padStart(2, '0');
       const year = parts[2];
       return `${year}-${month}-${day}`;
    }
  }
  // Jika DD/MM/YYYY
  if (dateStr.includes('/')) {
    const parts = dateStr.split('/');
    if (parts.length === 3) {
      const day = parts[0].padStart(2, '0');
      const month = parts[1].padStart(2, '0');
      const year = parts[2];
      return `${year}-${month}-${day}`;
    }
  }
  return dateStr;
}

function formatDateForSheet(dateStr) {
    if (!dateStr) return '';
    if (dateStr.match(/^\d{4}-\d{2}-\d{2}$/)) {
        const parts = dateStr.split('-'); // [YYYY, MM, DD]
        return `${parts[2]}-${parts[1]}-${parts[0]}`; // Jadi DD-MM-YYYY
    }
    return dateStr;
}

// =========================
// ROUTES API
// =========================

// 1. Master Pasien
app.get('/api/master-pasien', async (req, res) => {
  try {
    const countRes = await sheets.spreadsheets.values.get({
      spreadsheetId: process.env.GOOGLE_SHEET_ID,
      range: 'MASTER_PASIEN!D2'
    });
    const totalMaster = countRes.data.values ? countRes.data.values[0][0] : 0;

    const dataRes = await sheets.spreadsheets.values.get({
      spreadsheetId: process.env.GOOGLE_SHEET_ID,
      range: 'MASTER_PASIEN!A2:C'
    });

    const rows = dataRes.data.values || [];
    const data = rows.map(r => ({
      id: r[0] || '',
      mr: r[1] || '',
      nama: r[2] || ''
    }));

    res.json({ total: totalMaster, data: data });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Gagal ambil data" });
  }
});

app.post('/api/master-pasien', async (req, res) => {
  try {
    const { mr, nama } = req.body;
    if (!mr || !nama) return res.status(400).json({ error: "MR dan Nama wajib diisi" });

    const existingData = await sheets.spreadsheets.values.get({
      spreadsheetId: process.env.GOOGLE_SHEET_ID,
      range: 'MASTER_PASIEN!A2:A'
    });
    
    const rows = existingData.data.values || [];
    let lastId = 0;
    if (rows.length > 0) {
      const ids = rows.map(r => parseInt(r[0])).filter(n => !isNaN(n));
      lastId = Math.max(...ids, 0);
    }
    
    const newId = lastId + 1;

    await sheets.spreadsheets.values.append({
      spreadsheetId: process.env.GOOGLE_SHEET_ID,
      range: 'MASTER_PASIEN!A:C',
      valueInputOption: 'USER_ENTERED',
      insertDataOption: 'INSERT_ROWS',
      requestBody: { values: [[newId, mr, nama]] }
    });

    res.json({ message: "Pasien baru ditambahkan", id: newId });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 2. Dashboard
app.get('/api/dashboard', async (req, res) => {
  try {
    const { shift, tim, start, end } = req.query;
    const response = await sheets.spreadsheets.values.get({
      spreadsheetId: process.env.GOOGLE_SHEET_ID,
      range: 'DATA!A:P'
    });

    const rows = response.data.values || [];
    // Mapping Index: A(0), B(1), C(2)...
    // Status ada di O (Index 14), Vaskuler di H (Index 7)
    const rawData = rows.slice(1).map(r => ({
      tanggal: normalizeDate(r[0]), 
      shift: r[1] || '',        
      tim: r[2] || '',          
      vaskuler: r[7] || '',     
      status: r[14] || '',      
    }));

    const filtered = rawData.filter(d => {
      let match = true;
      if (shift && d.shift !== shift) match = false;
      if (tim && d.tim !== tim) match = false;
      if (start && d.tanggal < start) match = false;
      if (end && d.tanggal > end) match = false;
      return match;
    });

    let rawatInap = 0; let rawatJalan = 0;
    let avShunt = 0; let doubleLumen = 0;
    let countTim1 = 0; let countTim2 = 0;
    const chartMap = {};

    filtered.forEach(d => {
      if (d.status === 'Rawat Inap') rawatInap++;
      if (d.status === 'Rawat Jalan') rawatJalan++;
      if (d.vaskuler === 'AV-Shunt') avShunt++;
      if (d.vaskuler === 'Double Lumen') doubleLumen++;
      if (d.tim === 'Tim 1') countTim1++;
      else if (d.tim === 'Tim 2') countTim2++;

      const tgl = d.tanggal;
      if (!chartMap[tgl]) chartMap[tgl] = { total: 0, rawatInap: 0, rawatJalan: 0, avShunt: 0, doubleLumen: 0 };
      chartMap[tgl].total++;
      if (d.status === 'Rawat Inap') chartMap[tgl].rawatInap++;
      if (d.status === 'Rawat Jalan') chartMap[tgl].rawatJalan++;
      if (d.vaskuler === 'AV-Shunt') chartMap[tgl].avShunt++;
      if (d.vaskuler === 'Double Lumen') chartMap[tgl].doubleLumen++;
    });

    const chartData = Object.keys(chartMap).sort().map(key => ({ label: key, ...chartMap[key] }));

    res.json({
      totalPasien: filtered.length,
      rawatInap, rawatJalan,
      vaskuler: { avShunt, doubleLumen },
      bed: {
        tim1: { kapasitas: 15, terpakai: countTim1, sisa: 15 - countTim1 },
        tim2: { kapasitas: 14, terpakai: countTim2, sisa: 14 - countTim2 },
        total: 29
      },
      chart: chartData
    });

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Gagal hitung dashboard' });
  }
});

// 3. Laporan (GET & POST)
app.get('/api/laporan', async (req, res) => {
  try {
    const response = await sheets.spreadsheets.values.get({
      spreadsheetId: process.env.GOOGLE_SHEET_ID,
      range: 'DATA!A:P'
    });
    const rows = response.data.values || [];
    // Index: I=8(Jarum), J=9(AK1), K=10(Bicarb), L=11(Obat), M=12(Hb), N=13(Kt/V), O=14(Status), P=15(Ruang)
    const data = rows.slice(1).map(r => ({
      tanggal: normalizeDate(r[0]), shift: r[1], tim: r[2], nama: r[3], mr: r[4], bayar: r[5],
      hf: r[6], vaskuler: r[7], jarum: r[8], ak1: r[9], bicarb: r[10], obat: r[11], hb: r[12], ktv: r[13],
      status: r[14], ruang: r[15]
    }));
    res.json({ total: data.length, data });
  } catch (err) {
    res.status(500).json({ error: 'Gagal mengambil data' });
  }
});

app.post('/api/laporan', async (req, res) => {
  try {
    const { nama, mr, shift, tim, bayar, hf, vaskuler, jarum, ak1, bicarbonate, obat, hb, ktv, status, ruang, tanggal } = req.body;
    const row = [
      formatDateForSheet(tanggal), // A
      shift,          // B
      tim,            // C
      nama,           // D
      mr,             // E
      bayar,          // F
      hf,             // G
      vaskuler,       // H
      jarum,          // I
      ak1,            // J
      bicarbonate,    // K
      obat,           // L
      hb,             // M
      ktv,            // N
      status,         // O
      ruang           // P
    ];

    await sheets.spreadsheets.values.append({
      spreadsheetId: process.env.GOOGLE_SHEET_ID,
      range: 'DATA!A:P',
      valueInputOption: 'USER_ENTERED',
      insertDataOption: 'INSERT_ROWS',
      requestBody: { values: [row] }
    });

    res.json({ message: "Data berhasil disimpan" });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// 4. Rekap & PDF (Opsional - singkat saja)
app.get('/api/rekap', async (req, res) => {
  // Isi fungsi rekap sesuai kode sebelumnya jika diperlukan
  res.json({});
});

app.get('/api/pdf', async (req, res) => {
  // Isi fungsi PDF sesuai kode sebelumnya jika diperlukan
  res.send("Fitur PDF dinonaktifkan sementara");
});

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => console.log(`Server jalan di port ${PORT}`));