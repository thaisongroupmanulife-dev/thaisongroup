/* Thái Sơn Group – Non-invasive runtime enhancements for test data, email fields, Excel import/export, and on-screen 5-minute OTP */
(function () {
  if (window.__TS_ENHANCED__) return;
  window.__TS_ENHANCED__ = true;

  const MASTER_EMAIL = 'thaisongroupmanulife@gmail.com';
  const EMAIL_RE = /^[^\s@\r\n]{1,64}@[^\s@\r\n]+\.[^\s@\r\n]{2,}$/;
  const SUGGESTED_REGIONS = [
    'HCM16', 'HCM12', 'HCM01', 'HCM28', 'HCM39',
    'HCM04', 'HCM45', 'HCM08', 'GV01', 'HCM02',
    'HCM05', 'HCM07', 'HCM09', 'HCM11', 'HCM15',
    'HCM18', 'HCM20', 'BD01', 'DN01', 'HN01',
  ];
  const COLS_V2 = [
    'Họ và tên',
    'Ngày sinh (dd/mm/yyyy)',
    'Giới tính',
    'Số CCCD',
    'Số điện thoại',
    'Email',
    'Vị trí',
    'Khu vực',
    'Mật khẩu tạm (trống = tự tạo)',
  ];

  const isEmail = (v) => {
    const s = String(v ?? '').trim().toLowerCase();
    return s.length <= 254 && EMAIL_RE.test(s);
  };

  const normEmail = (v) => String(v ?? '').trim().toLowerCase();

  const isTestAcc = (a) =>
    Boolean(a && (a.isTest === true || String(a.name || '').startsWith('PSM thử ') || a.pw === 'Test2027@'));

  const escXml = (v) =>
    String(v ?? '')
      .replace(/[\x00-\x08\x0b-\x1f]/g, '')
      .replace(/[&<>"]/g, (c) => '&#' + c.charCodeAt(0) + ';');

  const colLetter = (index) => {
    let n = index + 1;
    let s = '';
    while (n > 0) {
      const m = (n - 1) % 26;
      s = String.fromCharCode(65 + m) + s;
      n = Math.floor((n - 1) / 26);
    }
    return s;
  };

  // Inject minimal cohesive styling for new chips / OTP countdown / badges
  const styleEl = document.createElement('style');
  styleEl.textContent = `
    .ts-chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;max-height:150px;overflow:auto;padding:4px 0}
    .ts-chip{padding:4px 10px;border-radius:999px;border:1px solid #e0b25566;background:#042a1c;color:#f0d69a;font-size:12px;font-weight:600;cursor:pointer}
    .ts-chip.on{background:#e0b255;color:#08301f;border-color:#e0b255}
    .ts-chip:disabled{opacity:.4;cursor:not-allowed;text-decoration:line-through}
    .ts-quick{display:flex;gap:6px;flex-wrap:wrap;margin-top:6px}
    .ts-quick button{padding:4px 10px;font-size:12px}
    .ts-badge-test{display:inline-block;padding:2px 7px;border-radius:999px;background:#e0b25522;border:1px solid #e0b25566;color:#f0d69a;font-size:10px;margin-left:6px}
    .ts-otp-box{margin:10px 0;padding:10px 12px;border-radius:8px;border:1px solid #e0b25566;background:#042a1c;font-size:13px;line-height:1.5;overflow-wrap:anywhere;word-break:break-word}
    .ts-otp-box.ok{border-color:#34d39988;background:#052e22;color:#d1fae5}
    .ts-otp-box.err{border-color:#f8717188;background:#3a1414;color:#fecaca}
    .ts-hint{font-size:12px;color:#d6e4dd;margin:6px 0 0}
    textarea.ts-ta{width:100%;min-height:58px;padding:8px 10px;border-radius:6px;border:1px solid #e0b25566;background:#fff;color:#122;font:inherit;resize:vertical}
    #dlg{align-items:start!important;overflow-y:auto!important;padding:24px 12px!important}
    #dlg .box{margin:auto!important;max-height:none!important}
    #dlg .box.ts-wide{max-width:560px}
  `;
  document.head.appendChild(styleEl);

  // Override fields helper (used by our overridden createForm and profile)
  function fieldsV2(a = {}, lock = false, isMgr = false) {
    const base = [
      ['name', 'Họ và tên', 'text'],
      ['dob', 'Ngày tháng năm sinh', 'date'],
      ['cccd', 'Số CCCD (12 số)', 'text'],
      ['phone', 'Số điện thoại', 'tel'],
      ['email', 'Email liên hệ', 'email'],
      ...(isMgr ? [] : [['code', 'Khu vực (ví dụ HCM16)', 'text']]),
    ];
    return `<div class="form">${base
      .map(([k, l, t]) => {
        const val = k === 'email' && isMgr && !a[k] ? MASTER_EMAIL : a[k] ?? '';
        const ro = lock && k === 'code' ? 'readonly' : '';
        const ph = k === 'email' ? 'placeholder="ten@gmail.com"' : '';
        return `<label>${l}<input id="f_${k}" type="${t}" value="${esc(val)}" ${ro} ${ph}></label>`;
      })
      .join('')}
      <label>Giới tính<select id="f_sex">${['Nam', 'Nữ', 'Khác']
        .map((v) => `<option ${a.sex === v ? 'selected' : ''}>${v}</option>`)
        .join('')}</select></label>
      <label>Vị trí<select id="f_pos">${POS.map(
        (v) => `<option ${a.pos === v ? 'selected' : ''}>${v}</option>`
      ).join('')}</select></label>
      ${isMgr ? `<label>Khu vực<input id="f_code" type="text" value="${esc(a.code || 'Thái Sơn APV')}"></label>` : ''}
    </div>`;
  }

  // Override global read() with email validation
  window.read = function read(isMgr) {
    const o = {};
    ['name', 'dob', 'sex', 'cccd', 'phone', 'email', 'code', 'pos'].forEach((k) => {
      const el = $('#f_' + k);
      o[k] = el ? el.value.trim() : '';
    });
    o.name = o.name.replace(/[<>'"\\`$]/g, '');
    o.email = normEmail(o.email);
    if (!isMgr) o.code = o.code.toUpperCase().replace(/\s/g, '');
    const e =
      !o.name || !o.dob
        ? 'Nhập đủ họ tên và ngày sinh'
        : !/^\d{12}$/.test(o.cccd)
          ? 'CCCD phải đủ 12 chữ số'
          : !/^0\d{9}$/.test(o.phone)
            ? 'Số điện thoại gồm 10 số, bắt đầu bằng 0'
            : !isEmail(o.email)
              ? 'Email không hợp lệ (ví dụ: ten@gmail.com)'
              : !isMgr && !/^[A-Z0-9]{3,10}$/.test(o.code)
                ? 'Khu vực gồm 3–10 chữ/số, ví dụ HCM16'
                : '';
    return e ? (alert(e), null) : o;
  };

  // Override createForm() with Email field
  window.createForm = function createForm() {
    dlg(
      `<h3>Khởi tạo tài khoản PSM+</h3>
      ${fieldsV2({}, false, false)}
      <p class="ts-hint">Khi đổi mật khẩu, mã OTP 6 chữ số sẽ hiển thị trực tiếp trên màn hình (hiệu lực <b>5 phút</b>).</p>
      <label>Mật khẩu tạm<input id="tp" type="password" readonly></label>
      <div class="row">
        <button class="g" type="button" onclick="$('#tp').value=tempPw()">Tạo mật khẩu tạm</button>
        <button type="button" onclick="createAcc()">Khởi tạo</button>
        <button class="g" type="button" onclick="close_()">Hủy</button>
      </div>`
    );
    const db = $('#db');
    if (db) db.classList.add('ts-wide');
  };

  // Override createAcc() to save Email
  window.createAcc = function createAcc() {
    const o = window.read(false);
    const t = $('#tp').value;
    if (!o) return;
    if (!t) return alert('Bấm “Tạo mật khẩu tạm” trước');
    const a = accs();
    if (a.some((x) => x.code === o.code)) return alert('Khu vực này đã có tài khoản');
    if (a.some((x) => x.cccd === o.cccd)) return alert('CCCD này đã có tài khoản');
    o.h = hash(t);
    o.tmp = t;
    o.pw = t;
    o.seed = o.code === 'HCM16' ? 'goc' : 0;
    o.isTest = false;
    a.push(o);
    st.del('ts.r.' + o.code + '.sop2027_hcm16_v1');
    putA(a);
    window.list();
    msg(
      'Đã khởi tạo ' + o.code,
      `<p>Gửi cho PSM+:<br>Tên đăng nhập: <b>${esc(o.cccd)}</b><br>Email: <b>${esc(o.email)}</b><br>Mật khẩu tạm: <b>${esc(t)}</b></p>`
    );
  };

  // Quick edit email dialog for existing accounts
  window.editEmail = function editEmail(code) {
    const a = accs();
    const x = a.find((v) => v.code === code);
    if (!x) return;
    dlg(
      `<h3>Cập nhật email – ${esc(code)}</h3>
      <p class="ts-hint">Tài khoản: <b>${esc(x.name)}</b> (CCCD: ${esc(x.cccd)})</p>
      <label>Email liên hệ<input id="ee_val" type="email" value="${esc(x.email || '')}" placeholder="ten@gmail.com"></label>
      <p id="ee_err" style="color:#fca5a5;font-size:12px;min-height:16px"></p>
      <div class="row">
        <button type="button" id="ee_save">Lưu email</button>
        <button class="g" type="button" onclick="close_()">Hủy</button>
      </div>`
    );
    $('#ee_save').onclick = () => {
      const val = normEmail($('#ee_val').value);
      if (!isEmail(val)) {
        $('#ee_err').textContent = 'Vui lòng nhập địa chỉ email hợp lệ.';
        return;
      }
      const arr = accs();
      const target = arr.find((v) => v.code === code);
      if (target) {
        target.email = val;
        putA(arr);
      }
      close_();
      window.list();
      msg('Đã cập nhật email', `<p>Đã lưu email <b>${esc(val)}</b> cho khu vực <b>${esc(code)}</b>.</p>`);
    };
    setTimeout(() => $('#ee_val')?.focus(), 50);
  };

  // Delete all test-data regions safely with explicit list confirmation
  window.clearTestData = function clearTestData() {
    const all = accs();
    const testAccs = all.filter(isTestAcc);
    if (!testAccs.length) {
      return msg('Không có dữ liệu thử', '<p>Hiện chưa có khu vực dữ liệu thử nào trong hệ thống.</p>');
    }
    const codes = testAccs.map((a) => a.code);
    ask(
      `Xóa hết ${codes.length} khu vực dữ liệu thử (${codes.join(', ')})? Toàn bộ tài khoản và số liệu thử sẽ bị xóa, dữ liệu khu vực thật vẫn giữ nguyên.`,
      'Xóa hết dữ liệu thử',
      () => {
        const keep = accs().filter((a) => !isTestAcc(a));
        putA(keep);
        const delPrefixes = codes.map((c) => 'ts.r.' + c + '.');
        try {
          Object.keys(localStorage)
            .filter((k) => delPrefixes.some((p) => k.startsWith(p)))
            .forEach((k) => st.del(k));
        } catch {}
        Object.keys(mem)
          .filter((k) => delPrefixes.some((p) => k.startsWith(p)))
          .forEach((k) => delete mem[k]);
        bar();
        window.list();
        msg('Đã xóa hết dữ liệu thử', `<p>Đã xóa ${codes.length} khu vực: <b>${esc(codes.join(', '))}</b>.</p>`);
      }
    );
  };

  // Interactive test-data creator modal: selectable count + selectable/custom region codes + optional test email
  window.testDataForm = function testDataForm() {
    const existingCodes = new Set(accs().map((a) => a.code));
    const selected = new Set();

    dlg(
      `<h3>Tạo khu vực dữ liệu thử</h3>
      <label>Số lượng khu vực muốn tạo (1 – 30)
        <input id="td_count" type="number" min="1" max="30" value="5">
      </label>
      <div class="ts-quick">
        ${[3, 5, 9, 12, 15, 20]
          .map((n) => `<button type="button" class="g" data-n="${n}">${n} khu vực</button>`)
          .join('')}
      </div>
      <label>Chọn nhanh các khu vực muốn tạo (tùy chọn):</label>
      <div class="ts-chips" id="td_chips">
        ${SUGGESTED_REGIONS.map(
          (code) =>
            `<button type="button" class="ts-chip" data-code="${code}" ${existingCodes.has(code) ? 'disabled title="Đã tồn tại"' : ''}>${code}</button>`
        ).join('')}
      </div>
      <label>Hoặc tự nhập mã khu vực muốn tạo (cách nhau dấu phẩy hoặc xuống dòng)
        <textarea id="td_custom" class="ts-ta" placeholder="Ví dụ: HCM55, CT01, HP02, DN05"></textarea>
      </label>
      <label>Email cho tài khoản thử (tùy chọn)
        <input id="td_email" type="email" placeholder="Để trống hoặc nhập email, ví dụ: ban@gmail.com">
      </label>
      <p class="ts-hint" id="td_preview">Nếu không chọn mã cụ thể, hệ thống sẽ tự lấy theo số lượng đã nhập.</p>
      <div class="row">
        <button type="button" id="td_go">Tạo dữ liệu thử</button>
        <button class="g" type="button" onclick="close_()">Hủy</button>
      </div>`
    );

    const db = $('#db');
    if (db) db.classList.add('ts-wide');

    const parseCustom = () =>
      $('#td_custom')
        .value.split(/[\s,;]+/)
        .map((s) => s.toUpperCase().replace(/[^A-Z0-9]/g, ''))
        .filter((s) => /^[A-Z0-9]{3,10}$/.test(s));

    const buildPlan = () => {
      const wantCount = Math.max(1, Math.min(30, parseInt($('#td_count').value, 10) || 1));
      const picked = [...selected, ...parseCustom()].filter(
        (c, i, arr) => arr.indexOf(c) === i && !existingCodes.has(c)
      );
      if (picked.length > 0) {
        return picked.slice(0, Math.max(wantCount, picked.length));
      }
      const list = [];
      for (const c of SUGGESTED_REGIONS) {
        if (!existingCodes.has(c)) list.push(c);
        if (list.length >= wantCount) break;
      }
      let seq = 1;
      while (list.length < wantCount && seq <= 99) {
        const auto = 'TS' + String(seq).padStart(2, '0');
        if (!existingCodes.has(auto) && !list.includes(auto)) list.push(auto);
        seq++;
      }
      return list;
    };

    const updatePreview = () => {
      const plan = buildPlan();
      const customCount = [...selected, ...parseCustom()].filter(
        (c, i, arr) => arr.indexOf(c) === i && !existingCodes.has(c)
      ).length;
      const modeText = customCount > 0 ? 'Danh sách tự chọn' : 'Tự chọn gợi ý';
      $('#td_preview').innerHTML = `${modeText} (${plan.length} khu vực): <b>${esc(plan.join(', '))}</b><br>Mật khẩu tạm mặc định: <b>Test2027@</b>`;
    };

    $('#td_chips').querySelectorAll('.ts-chip').forEach((btn) => {
      btn.onclick = () => {
        const code = btn.dataset.code;
        if (selected.has(code)) {
          selected.delete(code);
          btn.classList.remove('on');
        } else {
          selected.add(code);
          btn.classList.add('on');
        }
        if (selected.size > 0) {
          $('#td_count').value = String(selected.size);
        }
        updatePreview();
      };
    });

    db.querySelectorAll('.ts-quick button').forEach((btn) => {
      btn.onclick = () => {
        $('#td_count').value = btn.dataset.n;
        updatePreview();
      };
    });

    $('#td_count').oninput = updatePreview;
    $('#td_custom').oninput = updatePreview;
    updatePreview();

    $('#td_go').onclick = () => {
      const email = normEmail($('#td_email').value);
      if (email && !isEmail(email)) {
        return alert('Email cho dữ liệu thử không hợp lệ.');
      }
      const plan = buildPlan();
      if (!plan.length) {
        return alert('Không có mã khu vực hợp lệ mới để tạo (hoặc các mã đã tồn tại).');
      }
      const a = accs();
      const usedCccd = new Set(a.map((x) => x.cccd));
      const created = [];
      let num = 1;

      for (const code of plan) {
        if (a.some((x) => x.code === code)) continue;
        while (usedCccd.has(String(num).padStart(12, '0'))) num++;
        const cccd = String(num).padStart(12, '0');
        usedCccd.add(cccd);
        const seedVal = code === 'HCM16' ? 'goc' : 1000 + num * 77;
        a.push({
          code,
          cccd,
          name: 'PSM thử ' + code,
          dob: '1990-01-01',
          sex: num % 2 === 0 ? 'Nữ' : 'Nam',
          phone: '0900' + String(num).padStart(6, '0').slice(-6),
          email: email || '',
          pos: POS[(num - 1) % POS.length],
          h: hash('Test2027@'),
          tmp: 'Test2027@',
          pw: 'Test2027@',
          seed: seedVal,
          isTest: true,
        });
        created.push(code);
        num++;
      }

      putA(a);
      close_();
      window.list();
      msg(
        `Đã tạo ${created.length} khu vực dữ liệu thử`,
        `<p>Danh sách: <b>${esc(created.join(', '))}</b><br>Mật khẩu mặc định: <b>Test2027@</b>${email ? `<br>Email: <b>${esc(email)}</b>` : ''}</p>`
      );
    };
  };

  // Override legacy testData() to open the new interactive form
  window.testData = window.testDataForm;

  // Upgraded Excel template generator (supports column counts > 8 cleanly + Email column + correct DV refs)
  async function xlsxV2(file, sheets) {
    const z = new JSZip();
    const N = 'http://schemas.openxmlformats.org/';
    const ct = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
    z.file(
      '[Content_Types].xml',
      `<Types xmlns="${N}package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${ct}sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${ct}styles+xml"/>${sheets
        .map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${ct}worksheet+xml"/>`)
        .join('')}</Types>`
    );
    const R = N + 'officeDocument/2006/relationships';
    z.file(
      '_rels/.rels',
      `<Relationships xmlns="${N}package/2006/relationships"><Relationship Id="r1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`
    );
    z.file(
      'xl/workbook.xml',
      `<workbook xmlns="${N}spreadsheetml/2006/main" xmlns:r="${R}"><sheets>${sheets
        .map((s, i) => `<sheet name="${s.name}" sheetId="${i + 1}" r:id="r${i + 1}"/>`)
        .join('')}</sheets></workbook>`
    );
    z.file(
      'xl/_rels/workbook.xml.rels',
      `<Relationships xmlns="${N}package/2006/relationships">${sheets
        .map((_, i) => `<Relationship Id="r${i + 1}" Type="${R}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
        .join('')}<Relationship Id="s" Type="${R}/styles" Target="styles.xml"/></Relationships>`
    );
    z.file(
      'xl/styles.xml',
      `<styleSheet xmlns="${N}spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFF0D69A"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF063B27"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="3"><xf/><xf numFmtId="49" applyNumberFormat="1"/><xf fontId="1" fillId="2" numFmtId="49" applyFont="1" applyFill="1"/></cellXfs></styleSheet>`
    );
    sheets.forEach((s, i) => {
      const n = s.rows[0].length;
      z.file(
        `xl/worksheets/sheet${i + 1}.xml`,
        `<worksheet xmlns="${N}spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="${n}" width="26" style="1" customWidth="1"/></cols><sheetData>${s.rows
          .map(
            (r, j) =>
              `<row r="${j + 1}">${r
                .map((v, k) => `<c r="${colLetter(k)}${j + 1}" t="inlineStr" s="${j ? 1 : 2}"><is><t>${escXml(v)}</t></is></c>`)
                .join('')}</row>`
          )
          .join('')}</sheetData>${
          s.dv
            ? `<dataValidations count="2"><dataValidation type="list" sqref="C2:C500" allowBlank="1"><formula1>"Nam,Nữ,Khác"</formula1></dataValidation><dataValidation type="list" sqref="G2:G500" allowBlank="1"><formula1>"${POS.join(',')}"</formula1></dataValidation></dataValidations>`
            : ''
        }</worksheet>`
      );
    });
    const l = document.createElement('a');
    l.href = URL.createObjectURL(await z.generateAsync({type: 'blob'}));
    l.download = file;
    l.click();
  }

  window.readXlsx = async function readXlsx(f) {
    const z = await JSZip.loadAsync(f);
    const x = async (p) => new DOMParser().parseFromString(await z.file(p).async('string'), 'application/xml');
    const all = (n, t) => [...n.getElementsByTagNameNS('*', t)];
    const ss = z.file('xl/sharedStrings.xml')
      ? all(await x('xl/sharedStrings.xml'), 'si').map((s) => all(s, 't').map((t) => t.textContent).join(''))
      : [];
    const wb = await x('xl/workbook.xml');
    const rid = all(wb, 'sheet')[0].getAttribute('r:id');
    const rel = all(await x('xl/_rels/workbook.xml.rels'), 'Relationship')
      .find((r) => r.getAttribute('Id') === rid)
      .getAttribute('Target')
      .replace(/^\/?(xl\/)?/, 'xl/');
    return all(await x(rel), 'row').map((r) => {
      const o = [];
      all(r, 'c').forEach((c) => {
        const k =
          c
            .getAttribute('r')
            .replace(/\d/g, '')
            .split('')
            .reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0) - 1;
        const t = c.getAttribute('t');
        const v = all(c, 'v')[0]?.textContent ?? '';
        o[k] = t === 's' ? ss[+v] : t === 'inlineStr' ? all(c, 't').map((e) => e.textContent).join('') : v;
      });
      return Array.from({length: 9}, (_, i) => String(o[i] ?? '').trim());
    });
  };

  window.tplV2 = () =>
    xlsxV2('Mau_cap_tai_khoan_PSM.xlsx', [
      {name: 'Danh sach', rows: [COLS_V2], dv: 1},
      {
        name: 'Huong dan',
        rows: [
          COLS_V2,
          ['Nguyễn Văn A', '15/08/1990', 'Nam', '079090000001', '0901234567', 'nguyenvana@gmail.com', 'PSM', 'HCM99', ''],
        ],
      },
    ]);

  window.bulk = async function bulk(file) {
    let rows;
    try {
      rows = await window.readXlsx(file);
    } catch {
      return msg('Không đọc được file', '<p>Hãy dùng đúng file Excel mẫu (.xlsx).</p>');
    }
    const header = rows[0] || [];
    if (header[3] !== COLS_V2[3] || !String(header[5] || '').toLowerCase().includes('email')) {
      return msg(
        'Sai mẫu Excel',
        '<p>Mẫu mới có thêm cột <b>Email</b> (cột F). Vui lòng tải lại file Excel mẫu mới và điền vào sheet “Danh sach”.</p>'
      );
    }
    const a = accs();
    const ok = [];
    const bad = [];
    rows.slice(1).forEach((r, i) => {
      if (!r.some(Boolean)) return;
      let [name, dob, sex, cccd, phone, email, pos, code, pw] = r;
      name = name.replace(/[<>'"\\`$]/g, '');
      dob = isoDate(dob);
      if (/^\d{9,11}$/.test(cccd)) cccd = cccd.padStart(12, '0');
      if (/^[1-9]\d{8}$/.test(phone)) phone = '0' + phone;
      email = normEmail(email);
      pos = pos.toUpperCase();
      code = code.toUpperCase().replace(/\s/g, '');
      sex = sex || 'Nam';
      const e = !name
        ? 'thiếu họ tên'
        : !dob
          ? 'ngày sinh sai'
          : !['Nam', 'Nữ', 'Khác'].includes(sex)
            ? 'giới tính sai'
            : !/^\d{12}$/.test(cccd)
              ? 'CCCD phải 12 số'
              : !/^0\d{9}$/.test(phone)
                ? 'số điện thoại sai'
                : !isEmail(email)
                  ? 'email thiếu hoặc sai'
                  : !POS.includes(pos)
                    ? 'vị trí sai'
                    : !/^[A-Z0-9]{3,10}$/.test(code)
                      ? 'mã khu vực sai'
                      : a.some((x) => x.code === code)
                        ? 'khu vực đã có tài khoản'
                        : a.some((x) => x.cccd === cccd)
                          ? 'CCCD đã có tài khoản'
                          : pw && pw.length < 8
                            ? 'mật khẩu dưới 8 ký tự'
                            : '';
      if (e) return bad.push(`Dòng ${i + 2} (${esc(code)}): ${e}`);
      pw = pw || tempPw();
      const o = {
        name,
        dob,
        sex,
        cccd,
        phone,
        email,
        pos,
        code,
        h: hash(pw),
        tmp: pw,
        pw,
        seed: code === 'HCM16' ? 'goc' : 0,
        isTest: false,
      };
      a.push(o);
      ok.push(code);
      st.del('ts.r.' + code + '.sop2027_hcm16_v1');
    });
    putA(a);
    window.list();
    msg(
      `Đã cấp ${ok.length} tài khoản, lỗi ${bad.length} dòng`,
      `<p>${ok.length ? '<b>Thành công:</b> ' + esc(ok.join(', ')) : ''}</p><p>${bad.join('<br>')}</p>`
    );
  };

  const fi = $('#fi');
  if (fi) {
    fi.onchange = (e) => {
      const f = e.target.files[0];
      if (f) window.bulk(f);
    };
  }

  window.bulkFormV2 = () =>
    dlg(
      `<h3>Cấp tài khoản nhiều khu vực</h3>
      <p>1. Tải file mẫu mới (đã có cột <b>Email</b>).<br>2. Điền mỗi khu vực một dòng tại sheet <b>Danh sach</b>.<br>3. Chọn file đã điền để cấp tài khoản hàng loạt.</p>
      <div class="row">
        <button class="g" type="button" onclick="tplV2()">Tải Excel mẫu</button>
        <button type="button" onclick="$('#fi').value='';$('#fi').click()">Chọn file đã điền</button>
        <button class="g" type="button" onclick="close_()">Đóng</button>
      </div>`
    );

  window.accXlsxV2 = () =>
    xlsxV2('Tai_khoan_khu_vuc.xlsx', [
      {
        name: 'Tai khoan',
        rows: [
          ['Khu vực', 'Họ tên', 'Vị trí', 'Giới tính', 'Ngày sinh', 'CCCD (tên đăng nhập)', 'Điện thoại', 'Email', 'Mật khẩu', 'Loại mật khẩu', 'Loại dữ liệu'],
          ...accs().map((a) => [
            a.code,
            a.name,
            a.pos,
            a.sex,
            vn(a.dob),
            a.cccd,
            a.phone,
            a.email || '',
            a.pw || a.tmp || 'Cấp lại để hiển thị',
            a.tmp ? 'Tạm' : 'PSM+ tự đặt',
            isTestAcc(a) ? 'Dữ liệu thử' : 'Chính thức',
          ]),
        ],
      },
    ]);

  // Override list() with new test-data tools, email column, and edit email action
  window.list = function list() {
    show('list');
    const all = accs();
    const testCount = all.filter(isTestAcc).length;

    $('#pn').innerHTML = `
      <h2>Tài khoản khu vực</h2>
      <div class="row">
        <button type="button" onclick="createForm()">Khởi tạo tài khoản PSM+</button>
        <button class="g" type="button" onclick="testDataForm()">Tạo dữ liệu thử</button>
        <button class="r" type="button" onclick="clearTestData()" ${testCount ? '' : 'disabled style="opacity:.45;cursor:not-allowed"'}>Xóa hết dữ liệu thử (${testCount})</button>
        <button class="g" type="button" onclick="bulkFormV2()">Cấp tài khoản nhiều khu vực</button>
        <button class="g" type="button" onclick="accXlsxV2()">Xuất file Excel</button>
      </div>
      <div class="tw" style="margin-top:12px">
        <table>
          <tr>
            <th>Khu vực</th><th>Họ tên</th><th>Vị trí</th><th>Giới tính</th>
            <th>Ngày sinh</th><th>CCCD</th><th>Điện thoại</th><th>Email</th><th>Mật khẩu</th><th></th>
          </tr>
          ${
            all
              .map(
                (a) => `<tr>
            <td><b>${esc(a.code)}</b>${isTestAcc(a) ? '<span class="ts-badge-test">Thử</span>' : ''}</td>
            <td>${esc(a.name)}</td>
            <td>${esc(a.pos)}</td>
            <td>${esc(a.sex)}</td>
            <td>${esc(a.dob)}</td>
            <td>${esc(a.cccd)}</td>
            <td>${esc(a.phone)}</td>
            <td>${a.email ? esc(a.email) : '<span style="color:#fcd34d">Chưa có email</span>'}</td>
            <td>${
              a.pw || a.tmp
                ? `<span data-v="${esc(a.pw || a.tmp)}">••••••••</span> <button class="g" aria-label="Xem mật khẩu" onclick="const x=this.previousElementSibling;x.textContent=x.textContent==='••••••••'?x.dataset.v:'••••••••'">👁</button> ${a.tmp ? '(tạm)' : '(PSM+ đặt)'}`
                : 'Cấp lại để hiển thị'
            }</td>
            <td>
              <button class="g" type="button" onclick="open_('${esc(a.code)}')">Xem</button>
              <button class="g" type="button" onclick="editEmail('${esc(a.code)}')">Sửa email</button>
              <button class="g" type="button" onclick="reset_('${esc(a.code)}')">Cấp lại mật khẩu</button>
              <button class="r" type="button" onclick="del('${esc(a.code)}')">Xóa khu vực</button>
            </td>
          </tr>`
              )
              .join('') ||
            '<tr><td colspan="10">Chưa có khu vực. Bấm “Khởi tạo tài khoản PSM+” hoặc “Tạo dữ liệu thử” để thêm.</td></tr>'
          }
        </table>
      </div>`;
  };

  // Helpers for renamed Admin tổng (keeps original HTML 100% untouched)
  const getTitleV2 = () => (role === 'adm' ? 'Admin tổng' : 'Trưởng Vùng');
  const getAdmV2 = () => {
    const raw = st.get('ts.adm');
    const def = {
      h: hash('Adminthaisongroup2027@'),
      name: 'Admin tổng',
      pos: 'AVP',
      code: 'Thái Sơn APV',
      dob: '',
      sex: 'Nam',
      cccd: '',
      phone: '',
      email: MASTER_EMAIL,
    };
    if (!raw) return def;
    try {
      const parsed = JSON.parse(raw);
      if (parsed.name === 'Amin tổng') parsed.name = 'Admin tổng';
      if (parsed.h === hash('Aminthaisongroup2027@')) {
        parsed.h = hash('Adminthaisongroup2027@');
        st.set('ts.adm', JSON.stringify(parsed));
      }
      return parsed;
    } catch {
      return def;
    }
  };
  const getMeV2 = () => (role === 'adm' ? getAdmV2() : mgr());
  const putMeV2 = (m) => st.set(role === 'adm' ? 'ts.adm' : 'ts.mgr', JSON.stringify(m));

  // Migrate stored Admin record & rename home button immediately
  try {
    getAdmV2();
    const trBtn = $('#tr');
    if (trBtn) trBtn.textContent = 'Admin tổng';
  } catch {}

  // Override bar() so nav buttons always show "Admin tổng" instead of "Amin tổng"
  const _origBar = window.bar;
  window.bar = function bar() {
    if (typeof _origBar === 'function') _origBar();
    const barEl = $('#bar');
    if (barEl) {
      barEl.querySelectorAll('button').forEach((b) => {
        if (b.textContent && b.textContent.includes('Amin tổng')) {
          b.textContent = b.textContent.replaceAll('Amin tổng', 'Admin tổng');
        }
      });
    }
  };

  // Override mgrLogin() so Admin username is "adminthaisongroup" and password is "Adminthaisongroup2027@"
  window.mgrLogin = function mgrLogin(r = 'tv') {
    role = r;
    const isAdm = r === 'adm';
    const expectedUser = isAdm ? 'adminthaisongroup' : 'thaisongroup';
    dlg(
      `<h3>${getTitleV2()} đăng nhập</h3>
      <label>Tên đăng nhập<input id="mu" autocapitalize="off" spellcheck="false"></label>
      <label>Mật khẩu<input id="mp" type="password"></label>
      <p id="me"></p>
      <div class="row">
        <button id="go">Đăng nhập</button>
        <button class="g" onclick="close_()">Hủy</button>
      </div>`
    );
    const go = () => {
      const typedUser = $('#mu').value.trim();
      const typedPw = $('#mp').value;
      const curMe = getMeV2();
      if (typedUser !== expectedUser || hash(typedPw) !== curMe.h) {
        $('#me').textContent = 'Sai tên đăng nhập hoặc mật khẩu';
        return;
      }
      close_();
      enter('mgr');
    };
    $('#go').onclick = go;
    $('#mp').onkeydown = (e) => {
      if (e.key === 'Enter') go();
    };
    $('#mu').focus();
  };

  // Override profile() and saveMe() so Trưởng Vùng / Admin tổng also store Email
  window.profile = function profile() {
    show('me');
    const m = getMeV2();
    $('#pn').innerHTML = `
      <h2>Thông tin ${getTitleV2()}</h2>
      ${fieldsV2(m, false, true)}
      <div class="row"><button type="button" onclick="saveMe()">Cập nhật thông tin</button></div>`;
  };

  window.saveMe = function saveMe() {
    const o = window.read(true);
    if (o) {
      putMeV2({...getMeV2(), ...o});
      msg('Cập nhật thành công');
    }
  };

  // Override pwForm(): display 6-digit OTP directly on screen with 5-minute countdown & instant local verification
  const OTP_TTL_MS = 5 * 60 * 1000;
  let otpTimer = null;
  function stopOtpTimer() {
    if (otpTimer) {
      clearInterval(otpTimer);
      otpTimer = null;
    }
  }

  function formatMmSs(ms) {
    const s = Math.max(0, Math.ceil(ms / 1000));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  }

  window.pwForm = function pwForm(type) {
    stopOtpTimer();
    let target = null;
    let otp = null; // { code, expiresAt, newPw, id }

    const defaultCccd = who && who !== 'mgr' ? accs().find((a) => a.code === who)?.cccd || '' : $('#u')?.value || '';
    dlg(
      `<h3>Đổi mật khẩu ${type === 'mgr' ? getTitleV2() : 'PSM+'}</h3>
      ${type === 'psm' ? `<label>Số CCCD<input id="c0" value="${esc(defaultCccd)}"></label>` : ''}
      <label>Mật khẩu hiện tại<input id="c1" type="password"></label>
      <label>Mật khẩu mới (từ 8 ký tự, có chữ thường, chữ hoa, số, ký tự đặc biệt)<input id="c2" type="password"></label>
      <label>Nhập lại mật khẩu mới<input id="c3" type="password"></label>
      <div class="row"><button class="g" type="button" id="so">Yêu cầu OTP</button></div>
      <div id="om_info"></div>
      <div id="om_err"></div>
      ${type === 'psm' ? '<p class="ts-hint">Mật khẩu mới được lưu vào Tài khoản khu vực, Trưởng Vùng và Admin tổng xem được.</p>' : ''}
      <label>Nhập OTP (6 chữ số)<input id="c4" inputmode="numeric" maxlength="10" autocomplete="one-time-code" placeholder="Nhập 6 chữ số OTP"></label>
      <div class="row">
        <button type="button" id="ok">Hoàn thành</button>
        <button class="g" type="button" id="cc">Hủy</button>
      </div>`
    );

    const db = $('#db');
    if (db) db.classList.add('ts-wide');

    const setInfo = (html, cls = 'ok') => {
      const el = $('#om_info');
      if (!el) return;
      el.className = html ? 'ts-otp-box ' + cls : '';
      el.innerHTML = html;
    };

    const setErr = (html) => {
      const el = $('#om_err');
      if (!el) return;
      el.className = html ? 'ts-otp-box err' : '';
      el.innerHTML = html;
    };

    const check = () => {
      target = type === 'mgr' ? getMeV2() : accs().find((a) => a.cccd === $('#c0').value.trim());
      const n = $('#c2').value;
      if (!target || target.h !== hash($('#c1').value)) return 'Tài khoản hoặc mật khẩu hiện tại chưa đúng.';
      if (!(n.length >= 8 && /[a-z]/.test(n) && /[A-Z]/.test(n) && /\d/.test(n) && /[^A-Za-z0-9]/.test(n))) {
        return 'Mật khẩu mới chưa đủ điều kiện (tối thiểu 8 ký tự gồm chữ thường, chữ hoa, số, ký tự đặc biệt).';
      }
      if (n !== $('#c3').value) return 'Hai lần nhập mật khẩu mới không khớp.';
      if (n === $('#c1').value) return 'Mật khẩu mới phải khác mật khẩu cũ.';
      return '';
    };

    $('#cc').onclick = () => {
      stopOtpTimer();
      close_();
    };

    $('#so').onclick = () => {
      setErr('');
      const err = check();
      if (err) {
        setErr(esc(err));
        return;
      }

      otp = {
        code: String(100000 + rnd(900000)),
        expiresAt: Date.now() + OTP_TTL_MS,
        newPw: $('#c2').value,
        id: type === 'mgr' ? (role === 'adm' ? 'ADMIN_MASTER' : 'TV_MASTER') : target.cccd,
      };

      stopOtpTimer();
      const renderTick = () => {
        const left = otp.expiresAt - Date.now();
        if (left <= 0) {
          stopOtpTimer();
          setInfo('', '');
          setErr('Mã OTP đã hết hạn (quá 5 phút). Vui lòng bấm “Yêu cầu OTP” để lấy mã mới.');
          return;
        }
        setInfo(
          `<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
            <div>
              <div style="font-size:12px;color:#cde0d7">Mã OTP của bạn (hiệu lực <b>${formatMmSs(left)}</b>):</div>
              <div style="font-size:26px;font-weight:800;letter-spacing:6px;color:#ffe9ad;font-family:'Courier New',monospace">${esc(otp.code)}</div>
            </div>
            <button type="button" class="g" id="cp_otp" style="padding:6px 12px;font-size:12px">Sao chép</button>
          </div>`,
          'ok'
        );
        const cpBtn = $('#cp_otp');
        if (cpBtn) {
          cpBtn.onclick = () => {
            try {
              navigator.clipboard?.writeText(otp.code);
            } catch {}
            cpBtn.textContent = 'Đã chép';
            setTimeout(() => {
              if ($('#cp_otp')) $('#cp_otp').textContent = 'Sao chép';
            }, 1200);
          };
        }
      };

      renderTick();
      otpTimer = setInterval(renderTick, 1000);
      $('#so').textContent = 'Tạo lại OTP';
      setTimeout(() => $('#c4')?.focus(), 40);
    };

    const doVerify = () => {
      setErr('');
      const err = check();
      if (err) {
        setErr(esc(err));
        return;
      }
      const typed = ($('#c4')?.value || '').replace(/\D/g, '');
      const curId = type === 'mgr' ? (role === 'adm' ? 'ADMIN_MASTER' : 'TV_MASTER') : target.cccd;
      if (!otp) {
        setErr('Vui lòng bấm “Yêu cầu OTP” trước.');
        return;
      }
      if (Date.now() > otp.expiresAt) {
        stopOtpTimer();
        setInfo('', '');
        setErr('Mã OTP đã hết hạn (quá 5 phút). Vui lòng bấm “Yêu cầu OTP” để lấy mã mới.');
        return;
      }
      if (typed !== otp.code || otp.newPw !== $('#c2').value || otp.id !== curId) {
        setErr('Mã OTP chưa đúng hoặc thông tin mật khẩu đã thay đổi.');
        return;
      }

      stopOtpTimer();
      if (type === 'mgr') {
        putMeV2({...target, h: hash(otp.newPw)});
      } else {
        const arr = accs();
        const x = arr.find((v) => v.cccd === target.cccd);
        if (x) {
          x.h = hash(otp.newPw);
          x.pw = otp.newPw;
          delete x.tmp;
          putA(arr);
          log(x.code, 'Đổi mật khẩu');
        }
      }
      msg('Đổi mật khẩu thành công', '<p>Mật khẩu mới đã được cập nhật thành công.</p>');
    };

    $('#ok').onclick = doVerify;
    $('#c4').onkeydown = (e) => {
      if (e.key === 'Enter') doVerify();
    };
  };

})();
