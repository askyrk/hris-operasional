// Urutan sama dengan scores dan weights pada indicator_details di RPC.
window.quickEvalIndicators = (() => {
  'use strict';
  const general = [
    ['score_disiplin','Kedisiplinan',15],
    ['score_tanggung_jawab','Tanggung Jawab',15],
    ['score_etika','Etika & Perilaku',10],
    ['score_kerjasama','Kerja Sama',10],
    ['score_sop','Kepatuhan SOP',10]
  ];
  const categories = [
    ['Cleaning Service', /\b(cleaning|cs|ob|office\s+boy|kebersihan)\b/i,
      ['Kualitas Kebersihan Area','Ketuntasan Pekerjaan Sesuai Jadwal','Penggunaan dan Perawatan Peralatan']],
    ['Pramubakti', /\b(pramubakti|pramu|pantry|resepsionis)\b/i,
      ['Kualitas Pelayanan','Kecepatan dan Ketepatan Pelayanan','Kesiapan Ruangan dan Perlengkapan']],
    ['Maintenance', /\b(maintenance|teknisi|mekanik|listrik|ac|perawatan)\b/i,
      ['Kualitas Hasil Perbaikan','Kecepatan Penanganan Gangguan','Pelaksanaan Pemeliharaan Preventif']],
    ['Security', /\b(security|satpam|keamanan|pengamanan|danru)\b/i,
      ['Kewaspadaan dan Pengamanan Area','Pengendalian Akses dan Patroli','Penanganan dan Pelaporan Insiden']],
    ['Umum', /.*/, ['Kualitas Hasil Kerja','Ketepatan Waktu & Jadwal','Inisiatif & Kerapian Kerja']]
  ];
  return (job, savedCategory) => {
    const [category, , labels] = categories.find(([name]) => name === savedCategory) ||
      categories.find(([,pattern]) => pattern.test(job || ''));
    const special = labels.map((label,i) => ['score_khusus_' + (i+1),label,i === 0 ? 20 : 10]);
    return {category, general, special, all:general.concat(special)};
  };
})();
