/**
 * Arsip Unit List.
 *
 * Unit List yang berhasil dibaca saat jam arsip (04-07, 13-16, 20-23 WIB)
 * disalin ke Google Drive lewat Google Apps Script. Jam ditentukan oleh server.
 * Arsip dibuka dengan klik judul dashboard 5x, lalu memasukkan kunci akses.
 * Kunci diperiksa di server dan tidak boleh ditulis di file ini (repo publik).
 */
(function () {
    // URL Web App Apps Script (berakhiran /exec). Kosong = fitur nonaktif.
    const ARCHIVE_API_URL = window.ARCHIVE_API_URL || '';
    const MAX_BYTES = 25 * 1024 * 1024;

    let loadingFromArchive = false;
    let accessKey = ''; // hanya di memori, hilang saat halaman ditutup

    async function api(payload) {
        // Body string = text/plain, supaya tidak memicu CORS preflight.
        const res = await fetch(ARCHIVE_API_URL, { method: 'POST', body: JSON.stringify(payload) });
        const data = await res.json();
        if (!data.ok) throw new Error(data.error || 'Permintaan gagal');
        return data;
    }

    function toBase64(file) {
        return new Promise((resolve, reject) => {
            const r = new FileReader();
            r.onload = () => resolve(String(r.result).split(',')[1] || '');
            r.onerror = () => reject(r.error);
            r.readAsDataURL(file);
        });
    }

    // Dipanggil yp.js setelah Unit List berhasil dibaca.
    window.archiveUnitList = async function (file) {
        if (loadingFromArchive) { loadingFromArchive = false; return; }
        if (!ARCHIVE_API_URL || !file || file.size > MAX_BYTES) return;
        try {
            // Tanya server dulu: di luar jam arsip, file tidak dikirim sama sekali.
            const { open } = await api({ action: 'status' });
            if (!open) return;
            await api({ action: 'save', name: file.name, data: await toBase64(file) });
        } catch (err) {
            console.warn('[Arsip] Gagal menyimpan:', err.message);
        }
    };

    function loadIntoDashboard(file) {
        const input = document.getElementById('fileInv');
        const dt = new DataTransfer();
        dt.items.add(file);
        input.files = dt.files;
        loadingFromArchive = true; // jangan arsipkan ulang file dari arsip
        input.dispatchEvent(new Event('change'));
    }

    function el(tag, css, text) {
        const n = document.createElement(tag);
        n.style.cssText = css || '';
        if (text) n.textContent = text;
        return n;
    }

    const BTN = 'padding:10px 14px;border-radius:12px;font-weight:700;font-size:14px;cursor:pointer;';

    function openPanel() {
        if (document.getElementById('archivePanel')) return;
        const overlay = el('div', 'position:fixed;inset:0;z-index:1000;background:rgba(15,23,42,.6);display:flex;align-items:center;justify-content:center;padding:16px;');
        overlay.id = 'archivePanel';
        const box = el('div', 'background:#fff;color:#1e293b;border-radius:20px;padding:20px;width:100%;max-width:400px;max-height:80vh;overflow:auto;');
        overlay.appendChild(box);

        const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey); };
        const onKey = (e) => { if (e.key === 'Escape') close(); };
        document.addEventListener('keydown', onKey);
        overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });

        const msg = el('p', 'font-size:13px;color:#dc2626;margin-top:10px;min-height:18px;');

        function showKeyForm() {
            box.replaceChildren(el('h3', 'font-weight:800;font-size:18px;margin-bottom:12px;', 'Arsip Unit List'));
            const form = el('form');
            const input = el('input', 'width:100%;border:1px solid #cbd5e1;border-radius:12px;padding:10px 12px;margin-bottom:10px;');
            input.type = 'password';
            input.placeholder = 'Kunci akses';
            input.autocomplete = 'off';
            const btn = el('button', BTN + 'width:100%;background:#0064D2;color:#fff;', 'Buka');
            btn.type = 'submit';
            form.append(input, btn);
            form.addEventListener('submit', async (e) => {
                e.preventDefault();
                btn.disabled = true;
                msg.textContent = '';
                try {
                    const { files } = await api({ action: 'list', key: input.value.trim() });
                    accessKey = input.value.trim();
                    showList(files);
                } catch (err) {
                    msg.textContent = err.message;
                    btn.disabled = false;
                }
            });
            box.append(form, msg);
            input.focus();
        }

        function showList(files) {
            msg.textContent = '';
            box.replaceChildren(el('h3', 'font-weight:800;font-size:18px;margin-bottom:12px;', 'Arsip Unit List'));
            if (!files.length) box.append(el('p', 'font-size:14px;color:#64748b;', 'Belum ada arsip.'));
            files.forEach((f) => {
                const btn = el('button', BTN + 'display:block;width:100%;text-align:left;background:#f1f5f9;margin-bottom:8px;');
                btn.type = 'button';
                btn.append(
                    el('div', '', `${f.date.split('-').reverse().join('/')} · ${f.slot.replace('-', '.00 - ')}.00`),
                    el('div', 'font-weight:500;font-size:12px;color:#64748b;', `Upload terakhir ${f.time} WIB`)
                );
                btn.addEventListener('click', async () => {
                    box.querySelectorAll('button').forEach((b) => (b.disabled = true));
                    msg.style.color = '#64748b';
                    msg.textContent = 'Memuat...';
                    try {
                        const got = await api({ action: 'get', key: accessKey, name: f.name });
                        const bytes = Uint8Array.from(atob(got.data), (c) => c.charCodeAt(0));
                        close();
                        loadIntoDashboard(new File([bytes], got.name));
                    } catch (err) {
                        msg.style.color = '#dc2626';
                        msg.textContent = err.message;
                        box.querySelectorAll('button').forEach((b) => (b.disabled = false));
                    }
                });
                box.append(btn);
            });
            box.append(msg);
        }

        document.body.appendChild(overlay);
        if (accessKey) {
            box.append(el('p', 'font-size:14px;', 'Memuat...'));
            api({ action: 'list', key: accessKey }).then((r) => showList(r.files), () => { accessKey = ''; showKeyForm(); });
        } else {
            showKeyForm();
        }
    }

    // Pembuka: klik judul "Yard Planning Dashboard" 5x dalam 3 detik.
    const title = document.querySelector('.hero-shell h1');
    let clicks = [];
    if (title && ARCHIVE_API_URL) {
        title.addEventListener('click', () => {
            const now = Date.now();
            clicks = clicks.filter((t) => now - t < 3000).concat(now);
            if (clicks.length >= 5) { clicks = []; openPanel(); }
        });
    }
})();
