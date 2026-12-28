'use strict';

/**
 * BANKSHOP LINE BOT — 2027 Edition
 * ไฟล์เดียวจบ รันด้วยคำสั่ง: node server.js (Node.js 18 ขึ้นไป ไม่ต้อง npm install)
 *
 * ⚠️ ไฟล์นี้มี token จริงอยู่ข้างใน เก็บใน repo แบบ Private เท่านั้น และอย่าส่งต่อให้ใคร
 */

const crypto = require('crypto');
const http = require('http');

// เปลี่ยน token ใหม่เมื่อไหร่ แก้ที่บรรทัดนี้บรรทัดเดียว
const MY_TOKEN = 'sS4kjfKeiTz9FujmF3JMltwqfeZZdgERTBWdD32T4pzh0T2nsVAcd+NkM8qfbreAnt2iAIRsIAFVKNwnQj2VtYVCwKZYuDpy85K/Esz65da/Biqr/ZDt+CwJ9z0VCxM07WMc4ti4/kye8oZvlVEYYwdB04t89/1O/w1cDnyilFU=';

// ไม่บังคับ: ถ้าใส่ไว้ บอทจะตรวจว่าข้อความมาจาก LINE จริง
const MY_SECRET = '';

// ไม่บังคับ: userId ของแอดมิน (พิมพ์ myid หาบอท) เพื่อรับแจ้งเตือนออเดอร์
const MY_ADMIN_ID = '';

const TOKEN = (process.env.LINE_CHANNEL_ACCESS_TOKEN || process.env.CHANNEL_ACCESS_TOKEN || MY_TOKEN).trim();
const SECRET = (process.env.LINE_CHANNEL_SECRET || process.env.CHANNEL_SECRET || MY_SECRET).trim();
const ADMIN_USER_ID = (process.env.ADMIN_USER_ID || MY_ADMIN_ID).trim();

// ───────────── ตั้งค่าร้าน (แก้ตรงนี้ที่เดียว) ─────────────
const SHOP = 'BANKSHOP';

// หน้าตาบอท: 'text' = ข้อความธรรมดาแบบเดิม / 'card' = การ์ดดีไซน์ใหม่ 2027
const STYLE = 'card';

// เอฟเฟกต์ "กำลังพิมพ์..." ก่อนตอบ (มิลลิวินาที) ใส่ 0 = ปิด
const TYPING_MS = 700;

// โทนสี: พื้นดำ ปุ่มเขียวมะนาว (เปลี่ยนสีทั้งบอทได้ที่นี่)
const C = {
  bg: '#0B0C0E', surface: '#1C1D22', raised: '#2A2B32',
  text: '#F6F7F9', muted: '#A9ACB6', lime: '#D3FF6B', onLime: '#12140A',
  ais: '#7ED957', true: '#FF7A6B',
  limited: { text: '#FFD37A', bg: '#2B2314' },   // ป้ายโปรจำกัด
  unlimited: { text: '#D3FF6B', bg: '#1F2912' }  // ป้ายโปรไม่จำกัด
};

// limited: true = จำกัดปริมาณเน็ต / false = ไม่จำกัด (ป้ายและรายละเอียดเปลี่ยนตามเอง)
// data = ปริมาณเน็ต (แสดงบรรทัดแรกของรายละเอียด), note = ข้อความเสริม (เว้นว่างได้)
// active: false = ปิดขาย / true = เปิดขาย
const PACKAGES = [
  { id: 'AIS300', name: 'AIS 300', price: 300, speed: '10 Mbps', data: '100 GB', limited: true, note: '', validity: '30 วัน', accent: C.ais, active: true },
  { id: 'AIS350', name: 'AIS 350', price: 350, speed: '10 Mbps', data: 'ไม่อั้น', limited: false, note: 'ไม่ลดความเร็ว', validity: '30 วัน', accent: C.ais, active: true },
  { id: 'TRUE300', name: 'TRUE 300', price: 300, speed: '15 Mbps', data: '100 GB', limited: true, note: '', validity: '30 วัน', accent: C.true, active: true },
  { id: 'TRUE350', name: 'TRUE 350', price: 350, speed: '15 Mbps', data: 'ไม่อั้น', limited: false, note: 'ไม่ลดความเร็ว', validity: '30 วัน', accent: C.true, active: true }
];

const onSale = PACKAGES.filter(p => p.active);
const MINUTE = 60 * 1000;

// ───────────── หน่วยความจำชั่วคราว (หมดอายุเอง) ─────────────
class TtlMap {
  constructor(ttl) { this.ttl = ttl; this.map = new Map(); }
  set(key, value) {
    const now = Date.now();
    if (this.map.size > 5000) {
      for (const [k, v] of this.map) if (v.exp <= now) this.map.delete(k);
    }
    this.map.set(key, { value, exp: now + this.ttl });
  }
  get(key) {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    if (hit.exp <= Date.now()) { this.map.delete(key); return undefined; }
    return hit.value;
  }
  delete(key) { this.map.delete(key); }
}

const pending = new TtlMap(30 * MINUTE);       // userId -> แพ็กเกจที่กำลังรอเบอร์
const seenEvents = new TtlMap(60 * MINUTE);    // กัน LINE ส่ง event ซ้ำ
const recentOrders = new TtlMap(10 * MINUTE);  // userId -> ออเดอร์ล่าสุด กันส่งเบอร์เดิมซ้ำ
const lastOrder = new TtlMap(30 * MINUTE);     // ไว้บอกแอดมินเมื่อลูกค้าแก้เบอร์
const latest = new TtlMap(30 * 24 * 60 * MINUTE); // userId -> เบอร์ล่าสุด ใช้กับปุ่มใช้เบอร์เดิม (รีสตาร์ตแล้วเริ่มใหม่)
const adminPings = new TtlMap(5 * MINUTE);     // กันแจ้งเตือนแอดมินรัว

// สถานะล่าสุด แสดงที่หน้าแรกของเว็บ (ไม่แสดง token หรือข้อมูลลูกค้า)
const health = {
  webhook: '⏳ ยังไม่มีข้อความจาก LINE เข้ามา เช็ก Webhook URL และสวิตช์ Use webhook',
  reply: '⏳ ยังไม่เคยตอบกลับ',
  token: '', checkedAt: 0
};

// ───────────── LINE API ─────────────
async function lineApi(path, body) {
  try {
    const res = await fetch(`https://api.line.me/v2/bot/${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(8000)
    });
    const text = await res.text();
    if (!res.ok) {
      console.error(`LINE API ${path.split('/')[0]} ${res.status}:`, text);
      return null;
    }
    return text ? JSON.parse(text) : {};
  } catch (err) {
    console.error('LINE API error:', err.message);
    return null;
  }
}

const tokenOwner = new TtlMap(MINUTE); // replyToken -> userId ใช้แสดงเอฟเฟกต์กำลังพิมพ์

async function reply(replyToken, ...messages) {
  const chatId = tokenOwner.get(replyToken);
  if (TYPING_MS > 0 && chatId) {
    lineApi('chat/loading/start', { chatId, loadingSeconds: 5 }); // ถ้าพลาดก็ยังตอบตามปกติ
    await new Promise(done => setTimeout(done, TYPING_MS));
  }
  const result = await lineApi('message/reply', { replyToken, messages });
  health.reply = result ? '✅ ตอบกลับสำเร็จ' : '❌ LINE ไม่รับข้อความตอบกลับ ดูสาเหตุใน Logs ของโฮสต์';
  return result;
}

async function notifyAdmin(text) {
  if (!ADMIN_USER_ID) {
    return true; // ไม่ได้ใส่ไว้ แอดมินดูในแชต LINE OA แทน
  }
  return Boolean(await lineApi('message/push', { to: ADMIN_USER_ID, messages: [{ type: 'text', text }] }));
}

async function displayName(userId) {
  const profile = await lineApi(`profile/${userId}`);
  return (profile && profile.displayName) || 'ไม่ทราบชื่อ';
}

// ───────────── เวลาไทย ─────────────
const thaiNow = () => new Date(Date.now() + 7 * 60 * MINUTE); // อ่านค่าด้วย getUTC* เท่านั้น

function thaiStamp() {
  const d = thaiNow();
  const two = n => String(n).padStart(2, '0');
  return `${two(d.getUTCDate())}/${two(d.getUTCMonth() + 1)} เวลา ${two(d.getUTCHours())}:${two(d.getUTCMinutes())} น.`;
}

function greeting() {
  const h = thaiNow().getUTCHours();
  if (h >= 5 && h < 12) return 'สวัสดีตอนเช้าครับ ☀️';
  if (h >= 12 && h < 17) return 'สวัสดีตอนบ่ายครับ 😊';
  if (h >= 17 && h < 21) return 'สวัสดีตอนเย็นครับ 🌆';
  return 'สวัสดีครับ 🌙';
}

// ───────────── ชิ้นส่วนข้อความ ─────────────
const postback = (label, data, displayText = label) => ({ type: 'postback', label, data, displayText });
// กดแล้วเปิดแป้นพิมพ์ให้ลูกค้าส่งเบอร์ได้ทันที
const buyAction = (label, p, displayText = label) => ({ ...postback(label, `a=buy&p=${p.id}`, displayText), inputOption: 'openKeyboard' });
const editAction = p => ({ ...buyAction('แก้เบอร์', p), data: `a=edit&p=${p.id}` });
const quick = actions => ({ items: actions.map(action => ({ type: 'action', action })) });

const mainQuick = () => quick([
  ...onSale.map(p => buyAction(p.name, p)),
  postback('✨ ช่วยเลือก', 'a=guide'),
  postback('⚖️ เทียบแพ็กเกจ', 'a=compare'),
  postback('📞 เบอร์ที่แจ้งไว้', 'a=mine'),
  postback('👨‍💻 ติดต่อแอดมิน', 'a=admin')
]);

const say = (text, quickReply = mainQuick()) => ({ type: 'text', text, quickReply });

const fullData = p => [p.data, p.note].filter(Boolean).join(' ');
const limitLabel = p => (p.limited ? 'จำกัด' : 'ไม่จำกัด');

// รายละเอียดของแต่ละโปร คิดจากค่าใน PACKAGES
function details(p) {
  const days = parseInt(p.validity, 10);
  const gb = /GB/i.test(p.data) ? parseFloat(p.data) : 0;
  if (!p.limited) {
    return [`เน็ต${p.data} ไม่จำกัดปริมาณ`, p.note, `ความเร็ว ${p.speed}`, `ใช้ได้ ${p.validity}`].filter(Boolean);
  }
  return [
    `เน็ตรวม ${p.data}`,
    gb && days ? `เฉลี่ยวันละประมาณ ${(gb / days).toFixed(1)} GB` : '',
    p.note, `ความเร็ว ${p.speed}`, `ใช้ได้ ${p.validity}`
  ].filter(Boolean);
}

const txt = (text, size, color, extra = {}) => ({ type: 'text', text, size, color, ...extra });
const vbox = (contents, extra = {}) => ({ type: 'box', layout: 'vertical', contents, ...extra });
const hbox = (contents, extra = {}) => ({ type: 'box', layout: 'horizontal', contents, ...extra });

const limitChip = p => {
  const tone = p.limited ? C.limited : C.unlimited;
  return vbox([txt(limitLabel(p), 'xs', tone.text, { weight: 'bold' })], {
    flex: 0, cornerRadius: '20px', backgroundColor: tone.bg,
    paddingTop: '4px', paddingBottom: '4px', paddingStart: '11px', paddingEnd: '11px'
  });
};

const nameLine = (p, size = 'md') => ({
  type: 'text', gravity: 'center', contents: [
    { type: 'span', text: '● ', size: 'sm', color: p.accent },
    { type: 'span', text: p.name, size, weight: 'bold', color: p.accent }
  ]
});

const mainButton = (label, action) => vbox([txt(label, 'md', C.onLime, { weight: 'bold', align: 'center' })], {
  cornerRadius: '18px', paddingAll: '15px', backgroundColor: C.lime, action
});

const subButton = (label, action) => vbox([txt(label, 'sm', C.text, { weight: 'bold', align: 'center' })], {
  cornerRadius: '16px', paddingAll: '13px', backgroundColor: C.surface, action
});

const surface = (contents, extra = {}) => vbox(contents, { backgroundColor: C.surface, cornerRadius: '18px', paddingAll: '14px', ...extra });

const bubble = (size, contents) => ({
  type: 'bubble', size, body: vbox(contents, { paddingAll: '18px', spacing: 'lg', backgroundColor: C.bg })
});

// กล่องรายละเอียด: เหลือง = จำกัด, เขียว = ไม่จำกัด
function detailBox(p) {
  const tone = p.limited ? C.limited : C.unlimited;
  return vbox([
    txt(p.limited ? '⚠️ โปรนี้จำกัดปริมาณเน็ต' : '✅ โปรนี้ไม่จำกัดเน็ต', 'sm', tone.text, { weight: 'bold' }),
    ...details(p).map(line => txt(`• ${line}`, 'sm', C.text, { wrap: true }))
  ], { backgroundColor: tone.bg, cornerRadius: '18px', paddingAll: '14px', spacing: 'sm' });
}

// ถ้ามี phone แปลว่าลูกค้าส่งเบอร์มาก่อนแล้ว กดเลือกแพ็กเกจแล้วจบเลย
function packageBubble(p, phone) {
  const action = phone
    ? postback('เลือกแพ็กเกจนี้', `a=phone&p=${p.id}&t=${phone}`, `สมัคร ${p.name}`)
    : buyAction('เลือกแพ็กเกจนี้', p, `สมัคร ${p.name}`);
  return bubble('kilo', [
    hbox([nameLine(p), limitChip(p)]),
    { type: 'text', contents: [
      { type: 'span', text: String(p.price), size: 'lg', weight: 'bold', color: C.lime },
      { type: 'span', text: ` บาท • ${p.validity}`, size: 'sm', color: C.muted }
    ] },
    detailBox(p),
    { type: 'filler' },
    mainButton('เลือกแพ็กเกจนี้', action)
  ]);
}

// แถบขั้นตอน: เลือกแพ็กเกจ > แจ้งเบอร์ (จบ)
const stepper = done => hbox(['เลือกแพ็กเกจ', 'แจ้งเบอร์'].map((label, i) => vbox([
  vbox([{ type: 'filler' }], { height: '5px', cornerRadius: '3px', backgroundColor: i < done ? C.lime : C.raised }),
  txt(label, 'xs', i === done - 1 ? C.text : C.muted, { align: 'center', weight: i === done - 1 ? 'bold' : 'regular' })
], { flex: 1, spacing: 'sm' })), { spacing: 'xs' });

// การ์ดเบอร์โทร ใช้ทั้งตอนขอเบอร์ (ยังไม่มี phone) และตอนรับเบอร์แล้ว
// oldPhone = เบอร์ที่เคยแจ้ง (มีปุ่มใช้เบอร์เดิม), savedAt = เปิดดูเบอร์ที่แจ้งไว้
function phoneCard(p, phone, quickReply, { oldPhone, savedAt } = {}) {
  const typeNumber = { type: 'postback', label: 'พิมพ์เบอร์', data: `a=type&p=${p.id}`, inputOption: 'openKeyboard' };
  const title = savedAt ? 'เบอร์ที่แจ้งไว้ล่าสุด' : phone ? 'รับเบอร์เรียบร้อยครับ' : 'ส่งเบอร์ได้เลยครับ';
  const sub = savedAt ? `แจ้งเมื่อ ${savedAt}` : phone ? 'รอแอดมินทำรายการสักครู่นะครับ 🙏' : 'แตะช่องด้านล่าง หรือพิมพ์เบอร์ส่งในแชต';
  return {
    type: 'flex',
    altText: savedAt ? `${title} ${prettyPhone(phone)}`
      : phone ? `รับเบอร์ ${prettyPhone(phone)} แล้วครับ รอแอดมินทำรายการสักครู่นะครับ`
        : `เลือก ${p.name} แล้ว ส่งเบอร์มือถือ 10 หลักได้เลยครับ`,
    contents: bubble('mega', [
      vbox([
        ...(savedAt ? [] : [txt(phone ? '● ครบแล้ว' : '● ขั้นที่ 2 จาก 2', 'sm', phone ? C.lime : C.true, { weight: 'bold' })]),
        txt(title, 'lg', C.text, { weight: 'bold', wrap: true }),
        txt(sub, 'sm', C.muted, { wrap: true })
      ], { spacing: 'sm' }),
      ...(savedAt ? [] : [stepper(2)]),
      surface([
        txt(phone ? 'เบอร์ที่แจ้ง' : 'เบอร์มือถือ 10 หลัก', 'xs', C.muted, { align: 'center' }),
        txt(phone ? prettyPhone(phone) : '0••-•••-••••', 'xl', phone ? C.text : C.muted, { weight: 'bold', align: 'center' })
      ], { spacing: 'xs', ...(phone ? {} : { borderWidth: '2px', borderColor: C.lime, action: typeNumber }) }),
      surface([
        hbox([nameLine(p), limitChip(p)]),
        hbox([
          txt(`${p.data} • ${p.speed} • ${p.validity.replace(' ', '\u00A0')}`, 'xs', C.muted, { wrap: true, flex: 5, gravity: 'center' }),
          txt(`${p.price} บาท`, 'md', C.text, { weight: 'bold', align: 'end', flex: 3 })
        ], { spacing: 'md' })
      ], { spacing: 'md' }),
      ...(phone
        ? [subButton('เบอร์ผิด? แก้เบอร์', editAction(p))]
        : [vbox([
          mainButton('พิมพ์เบอร์', typeNumber),
          ...(oldPhone ? [subButton(`ใช้เบอร์เดิม ${prettyPhone(oldPhone)}`,
            postback('ใช้เบอร์เดิม', `a=phone&p=${p.id}&t=${oldPhone}`, `ใช้เบอร์เดิม ${prettyPhone(oldPhone)}`))] : [])
        ], { spacing: 'md' })])
    ]),
    quickReply
  };
}

const plainCard = (altText, contents) => ({
  type: 'flex', altText: altText.slice(0, 400), contents: bubble('mega', contents), quickReply: mainQuick()
});

function welcomeCard() {
  const half = (label, action) => vbox([subButton(label, action)], { flex: 1 });
  return plainCard(`ยินดีต้อนรับสู่ ${SHOP}`, [
    vbox([
      txt(greeting(), 'sm', C.muted),
      txt(SHOP, 'xl', C.text, { weight: 'bold' }),
      txt('เน็ตรายเดือน AIS และ TRUE', 'sm', C.muted, { wrap: true })
    ], { spacing: 'xs' }),
    txt('เลือกแพ็กเกจ แล้วแจ้งเบอร์ แค่นี้จบเลยครับ', 'sm', C.lime, { weight: 'bold', wrap: true }),
    hbox([half('✨ ช่วยเลือก', postback('ช่วยเลือก', 'a=guide')), half('⚖️ เทียบแพ็กเกจ', postback('เทียบแพ็กเกจ', 'a=compare'))], { spacing: 'md' })
  ]);
}

// เทียบทุกแพ็กเกจในการ์ดเดียว แยกกลุ่มไม่จำกัด/จำกัด แตะแถวไหนก็สมัครได้เลย
function compareMessages() {
  if (STYLE !== 'card') return [say(packageText())];
  const line = p => hbox([
    vbox([nameLine(p), txt(`${p.data} • ${p.speed}`, 'sm', C.text), txt([p.validity, p.note].filter(Boolean).join(' • '), 'xs', C.muted, { wrap: true })], { flex: 1, spacing: 'xs' }),
    vbox([txt(`${p.price} บาท`, 'sm', C.onLime, { weight: 'bold', align: 'center' })], {
      flex: 0, width: '78px', backgroundColor: C.lime, cornerRadius: '20px', paddingTop: '9px', paddingBottom: '9px'
    })
  ], { backgroundColor: C.surface, cornerRadius: '18px', paddingAll: '14px', spacing: 'md', alignItems: 'center', action: buyAction('เลือก', p, `สมัคร ${p.name}`) });
  const group = (title, tone, list) => (list.length ? [vbox([txt(title, 'sm', tone.text, { weight: 'bold' }), ...list.map(line)], { spacing: 'md' })] : []);
  return [plainCard(`เทียบแพ็กเกจ: ${onSale.map(p => `${p.name} ${limitLabel(p)}`).join(', ')}`, [
    vbox([txt('เทียบแพ็กเกจ', 'lg', C.text, { weight: 'bold' }), txt('แตะแพ็กเกจที่ต้องการได้เลย', 'sm', C.muted)], { spacing: 'xs' }),
    ...group('✅ ไม่จำกัดเน็ต', C.unlimited, onSale.filter(p => !p.limited)),
    ...group('⚠️ จำกัดปริมาณเน็ต', C.limited, onSale.filter(p => p.limited))
  ])];
}

// ช่วยเลือก: ถามการใช้งาน > ถามค่าย > แนะนำแพ็กเกจ
const USES = { light: '💬 แชต เล่นโซเชียล', heavy: '🎬 ดูหนัง เล่นเกม' };
const brandsOnSale = [...new Set(onSale.map(p => p.name.split(' ')[0]))];

function guideMessages(use, brand) {
  const ask = (title, step, choices) => STYLE === 'card'
    ? [plainCard(title, [
      vbox([txt(`● ช่วยเลือก ${step} จาก 2`, 'sm', C.true, { weight: 'bold' }), txt(title, 'lg', C.text, { weight: 'bold', wrap: true })], { spacing: 'sm' }),
      vbox(choices.map(([label, data]) => subButton(label, postback(label, data))), { spacing: 'md' })
    ])]
    : [say(title, quick(choices.map(([label, data]) => postback(label, data))))];

  if (!USES[use]) return ask('ปกติใช้เน็ตแบบไหนครับ?', 1, Object.entries(USES).map(([k, label]) => [label, `a=guide&u=${k}`]));
  if (!brand && brandsOnSale.length > 1) {
    return ask('ใช้ซิมค่ายไหนครับ?', 2, brandsOnSale.map(b => [`ซิม ${b}`, `a=guide&u=${use}&b=${b}`]));
  }
  // ใช้ทั่วไป = ราคาถูกสุดของค่าย, ใช้หนัก = โปรไม่จำกัดก่อน
  const list = onSale.filter(p => !brand || p.name.startsWith(brand)).sort((a, b) => a.price - b.price);
  if (!list.length) return packageMenu();
  const pick = use === 'heavy' ? list.find(p => !p.limited) || list[list.length - 1] : list[0];
  return packageMenu([pick], `แนะนำ ${pick.name} ครับ เป็นโปร${limitLabel(pick)}เน็ต 👇`);
}

function myNumberMessages(userId) {
  const saved = latest.get(userId);
  const p = saved && PACKAGES.find(x => x.id === saved.id);
  if (!p) return [say('ไม่พบเบอร์ที่แจ้งไว้ครับ เลือกแพ็กเกจแล้วส่งเบอร์ได้เลย หรือกดติดต่อแอดมินได้ครับ')];
  if (STYLE === 'card') return [phoneCard(p, saved.phone, mainQuick(), { savedAt: saved.at })];
  return [say(`เบอร์ที่แจ้งไว้ล่าสุด\n\n📱 แพ็กเกจ ${p.name}\n📞 เบอร์ ${prettyPhone(saved.phone)}\n🕒 ${saved.at}`)];
}

const packageCards = (list = onSale, phone) => ({
  type: 'flex',
  altText: `แพ็กเกจ ${SHOP}: ${list.map(p => p.name).join(', ')}`.slice(0, 400),
  contents: { type: 'carousel', contents: list.map(p => packageBubble(p, phone)) },
  quickReply: mainQuick()
});

function packageText(list = onSale) {
  const brands = [...new Set(list.map(p => p.name.split(' ')[0]))];
  return brands.map(brand => [
    `📱 ${brand}`,
    ...list.filter(p => p.name.startsWith(brand)).map(p => `• ${p.name} (${limitLabel(p)}) — ${p.price} บาท / ${p.speed} / ${fullData(p)} / ${p.validity}`)
  ].join('\n')).join('\n\n');
}

function packageMenu(list = onSale, intro = 'สนใจแพ็กเกจไหนครับ?') {
  if (STYLE === 'card') return [{ type: 'text', text: intro }, packageCards(list)];
  return [say(`${intro}\n\n${packageText(list)}\n\nกดปุ่มด้านล่าง หรือพิมพ์ชื่อแพ็กเกจที่ต้องการได้เลยครับ 👇`)];
}

function welcome() {
  if (STYLE === 'card') return [welcomeCard(), packageCards()];
  return packageMenu(onSale, `${greeting()}\nยินดีต้อนรับสู่ ${SHOP}`);
}

// ───────────── อ่านข้อความลูกค้า ─────────────
const thaiDigits = s => s.replace(/[๐-๙]/g, c => String('๐๑๒๓๔๕๖๗๘๙'.indexOf(c)));
const prettyPhone = t => `${t.slice(0, 3)}-${t.slice(3, 6)}-${t.slice(6)}`;
const PHONE = /(?<!\d)(?:\+?66[\s.-]*|0)[689](?:[\s.-]*\d){8}(?!\d)/;

function findPhone(text) {
  const m = text.match(PHONE);
  return m ? m[0].replace(/\D/g, '').replace(/^66/, '0') : null;
}

const isOnlyPhone = text => PHONE.test(text) && text.replace(PHONE, '').trim() === '';

function findPackage(text, list) {
  return list.find(p => {
    const [brand, price] = p.name.split(' ');
    return new RegExp(`${brand}[\\s-]*${price}(?!\\d)`, 'i').test(text);
  });
}

// ───────────── ขั้นตอนการขาย ─────────────
function askPhone(userId, p, editing = false) {
  const oldPhone = editing ? undefined : (latest.get(userId) || {}).phone;
  pending.set(userId, p.id);
  const quickReply = quick([
    ...(oldPhone ? [postback('📞 ใช้เบอร์เดิม', `a=phone&p=${p.id}&t=${oldPhone}`, `ใช้เบอร์เดิม ${prettyPhone(oldPhone)}`)] : []),
    postback('เปลี่ยนแพ็กเกจ', 'a=menu'), postback('ยกเลิก', 'a=cancel'), postback('👨‍💻 ติดต่อแอดมิน', 'a=admin')]);
  if (STYLE === 'card') return phoneCard(p, null, quickReply, { oldPhone });
  return say(
    `📱 แพ็กเกจ ${p.name}\n\n💰 ราคา ${p.price} บาท\n🚀 ความเร็ว ${p.speed}\n📶 ปริมาณเน็ต ${fullData(p)} (${limitLabel(p)})\n🗓️ ระยะเวลา ${p.validity}\n\nส่งเบอร์โทรศัพท์ 10 หลักที่ต้องการสมัครได้เลยครับ`,
    quickReply
  );
}

function askPackageFor(phone) {
  const ask = `ได้รับเบอร์ ${prettyPhone(phone)} แล้วครับ\nต้องการสมัครแพ็กเกจไหนครับ?`;
  const quickReply = quick([...onSale.map(p => postback(p.name, `a=phone&p=${p.id}&t=${phone}`)), postback('ยกเลิก', 'a=cancel')]);
  if (STYLE === 'card') return [{ type: 'text', text: ask }, { ...packageCards(onSale, phone), quickReply }];
  return [say(ask, quickReply)];
}

async function takeOrder(event, userId, p, phone) {
  pending.delete(userId);
  const afterOrder = quick([editAction(p), postback('👨‍💻 ติดต่อแอดมิน', 'a=admin')]);
  const key = `${p.id}:${phone}`;

  if (recentOrders.get(userId) === key) {
    await reply(event.replyToken, say(`เบอร์ ${prettyPhone(phone)} รับไว้เรียบร้อยแล้วครับ ✅\nรอแอดมินทำรายการสักครู่นะครับ 🙏`, afterOrder));
    return;
  }
  recentOrders.set(userId, key);
  latest.set(userId, { id: p.id, phone, at: thaiStamp() });
  const previous = lastOrder.get(userId);
  lastOrder.set(userId, `${p.name} เบอร์ ${phone}`);

  await reply(event.replyToken, STYLE === 'card'
    ? phoneCard(p, phone, afterOrder)
    : say(
    `ได้รับเบอร์เรียบร้อยแล้วครับ ✅\n\n📱 แพ็กเกจ ${p.name}\n📞 เบอร์ ${prettyPhone(phone)}\n💰 ราคา ${p.price} บาท\n\nรอแอดมินทำรายการสักครู่นะครับ 🙏`,
    afterOrder
  ));

  const name = await displayName(userId);
  const sent = await notifyAdmin(
    `🔔 ลูกค้าส่งเบอร์แล้ว\n\nลูกค้า: ${name}\nแพ็กเกจ: ${p.name}\nเบอร์: ${phone}\nราคา: ${p.price} บาท${previous ? `\n\n⚠️ ก่อนหน้านี้ส่ง: ${previous}\nอาจเป็นการแก้เบอร์หรือสั่งเพิ่ม เช็กกับลูกค้าก่อนทำรายการ` : ''}`
  );
  if (!sent) console.error(`แจ้งแอดมินไม่สำเร็จ: ${name} | ${p.name} | ${phone}`);
}

async function contactAdmin(event, userId, text) {
  pending.delete(userId);
  await reply(event.replyToken, say('พิมพ์รายละเอียดหรือปัญหาที่พบไว้ได้เลยครับ เดี๋ยวแอดมินเข้ามาดูแลครับ 🙏'));
  if (!adminPings.get(userId)) {
    adminPings.set(userId, true);
    await notifyAdmin(`💬 ลูกค้าขอคุยกับแอดมิน\n\nลูกค้า: ${await displayName(userId)}\nข้อความ: ${text.slice(0, 300)}`);
  }
}

async function cancel(event, userId) {
  pending.delete(userId);
  await reply(event.replyToken, say('ยกเลิกให้แล้วครับ สนใจแพ็กเกจเมื่อไหร่กดดูได้เลยครับ'));
}

// ───────────── จัดการ event ─────────────
async function handlePostback(event, userId) {
  const q = new URLSearchParams(event.postback.data);
  const p = onSale.find(x => x.id === q.get('p'));
  const phone = findPhone(q.get('t') || '');
  const token = event.replyToken;

  switch (q.get('a')) {
    case 'menu': return reply(token, ...packageMenu());
    case 'admin': return contactAdmin(event, userId, 'กดปุ่มติดต่อแอดมิน');
    case 'cancel': return cancel(event, userId);
    case 'buy': return reply(token, ...(p ? [askPhone(userId, p)] : packageMenu()));
    case 'edit': return reply(token, ...(p ? [askPhone(userId, p, true)] : packageMenu()));
    case 'compare': return reply(token, ...compareMessages());
    case 'guide': return reply(token, ...guideMessages(q.get('u'), q.get('b')));
    case 'mine': return reply(token, ...myNumberMessages(userId));
    case 'type': if (p) pending.set(userId, p.id); return; // แค่เปิดแป้นพิมพ์ ไม่ต้องตอบ
    case 'phone': return p && phone ? takeOrder(event, userId, p, phone) : reply(token, ...packageMenu());
  }
}

async function handleText(event, userId) {
  const text = thaiDigits(event.message.text.trim());
  const token = event.replyToken;

  if (/^my\s*id$/i.test(text)) return reply(token, { type: 'text', text: userId });
  if (/^(ยกเลิก|cancel)$/i.test(text)) return cancel(event, userId);
  if (/แอดมิน|ช่วยเหลือ|\b(admin|help)\b/i.test(text)) return contactAdmin(event, userId, text);

  const phone = findPhone(text);
  let selected = findPackage(text, onSale);
  if (!selected && /^(300|350)$/.test(text)) {
    const matches = onSale.filter(p => String(p.price) === text);
    if (matches.length === 1) selected = matches[0];
    else if (matches.length > 1) return reply(token, ...packageMenu(matches));
  }

  if (selected && phone) return takeOrder(event, userId, selected, phone);
  if (selected) return reply(token, askPhone(userId, selected));

  if (findPackage(text, PACKAGES)) {
    return reply(token, ...packageMenu(onSale, 'แพ็กเกจนี้ปิดขายแล้วครับ ตอนนี้มีตามนี้ครับ'));
  }

  const waiting = onSale.find(p => p.id === pending.get(userId));
  if (phone && waiting) return takeOrder(event, userId, waiting, phone);
  if (phone && isOnlyPhone(text)) return reply(token, ...askPackageFor(phone));
  if (waiting && /^[+\d\s.-]{5,}$/.test(text)) {
    const count = text.replace(/\D/g, '').replace(/^66/, '0').length;
    const why = count === 10 ? 'เบอร์นี้ไม่ใช่เบอร์มือถือครับ' : `เบอร์นี้มี ${count} หลักครับ`;
    return reply(token, say(`${why} 🙏\nขอเบอร์มือถือ 10 หลัก ขึ้นต้นด้วย 06, 08 หรือ 09 ครับ`, quick([postback('ยกเลิก', 'a=cancel')])));
  }

  if (/^(สวัสดี|หวัดดี|ดีครับ|ดีค่ะ|เริ่ม|เมนู|menu|hi|hello)\s*(ครับ|คับ|ค่ะ|คะ|จ้า)?[\s!.]*$/i.test(text)) {
    return reply(token, ...welcome());
  }
  if (/^(เช็[กค]เบอร์|เบอร์ที่แจ้ง)/.test(text)) return reply(token, ...myNumberMessages(userId));
  if (text.length <= 40 && /จำกัด|ไม่อั้น|unlimited/i.test(text)) {
    const wantFree = /ไม่จำกัด|ไม่อั้น|unlimited/i.test(text);
    const wantCapped = /จำกัด/.test(text.replace(/ไม่จำกัด/g, ''));
    const list = onSale.filter(p => p.limited === wantCapped);
    if (wantFree !== wantCapped && list.length) return reply(token, ...packageMenu(list, `โปร${wantCapped ? 'จำกัด' : 'ไม่จำกัด'}เน็ตมีตามนี้ครับ`));
    return reply(token, ...compareMessages());
  }
  if (/เทียบ/.test(text)) return reply(token, ...compareMessages());
  if (/ช่วยเลือก|แนะนำ|อันไหนดี|ตัวไหนดี/.test(text)) return reply(token, ...guideMessages());
  if (/สมัคร|สนใจ|แพ[็]?[กค]เก[็]?จ|โปรโมชั่น|^โปร|ราคา/.test(text)) return reply(token, ...packageMenu());

  const brand = /^(ais|เอไอเอส)$/i.test(text) ? 'AIS' : /^(true|ทรู)$/i.test(text) ? 'TRUE' : '';
  const branded = onSale.filter(p => brand && p.name.startsWith(brand));
  if (branded.length) return reply(token, ...packageMenu(branded));

  // ข้อความอื่น ๆ บอทจะเงียบ ให้แอดมินตอบเอง (เหมือนเดิม)
}

async function handleEvent(event) {
  const source = event.source || {};
  if (source.type !== 'user' || !source.userId || !event.replyToken) return; // ไม่ตอบในกลุ่ม
  if (event.mode === 'standby') return;

  if (event.webhookEventId) {
    if (seenEvents.get(event.webhookEventId)) return;
    seenEvents.set(event.webhookEventId, true);
  }

  tokenOwner.set(event.replyToken, source.userId);

  if (event.type === 'follow') return reply(event.replyToken, ...welcome());
  if (event.type === 'postback') return handlePostback(event, source.userId);
  if (event.type === 'message' && event.message.type === 'text') return handleText(event, source.userId);
}

// ───────────── เซิร์ฟเวอร์ ─────────────
function validSignature(rawBody, signature) {
  if (!SECRET) return true; // ไม่ได้ใส่ secret = ข้ามการตรวจ เหมือนไฟล์เดิม
  if (!signature) return false;
  const expected = crypto.createHmac('sha256', SECRET).update(rawBody).digest();
  const given = Buffer.from(signature, 'base64');
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

async function statusPage() {
  if (TOKEN && Date.now() - health.checkedAt > MINUTE) {
    health.checkedAt = Date.now();
    health.token = (await lineApi('info')) ? '✅ ใช้งานได้' : '❌ ใช้ไม่ได้ ออก token ใหม่แล้วแก้ที่ MY_TOKEN';
  }
  return [
    `${SHOP} BOT 2027`, '',
    `1. Access token: ${TOKEN ? health.token || '⏳ กำลังเช็ก รีเฟรชอีกครั้ง' : '❌ ยังไม่ได้ใส่ MY_TOKEN'}`,
    `2. Channel secret: ${SECRET ? '✅ ตั้งแล้ว' : '⚠️ ไม่ได้ใส่ (ไม่บังคับ บอทตอบได้ปกติ)'}`,
    `3. แจ้งเตือนแอดมิน: ${ADMIN_USER_ID ? '✅ ตั้งแล้ว' : '⚠️ ไม่ได้ใส่ (ไม่บังคับ ดูเบอร์ลูกค้าในแชต LINE OA)'}`,
    `4. รับข้อความจาก LINE: ${health.webhook}`,
    `5. ตอบกลับลูกค้า: ${health.reply}`
  ].join('\n');
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size <= 1024 * 1024) chunks.push(chunk);
    });
    req.on('end', () => resolve(size > 1024 * 1024 ? null : Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(body);
}

async function handleRequest(req, res) {
  const path = req.url.split('?')[0].replace(/\/+$/, '') || '/';

  if (req.method === 'GET' || req.method === 'HEAD') {
    if (path === '/') return send(res, 200, await statusPage());
    if (path === '/webhook') return send(res, 200, 'LINE WEBHOOK READY');
    return send(res, 404, 'Not found');
  }
  if (req.method !== 'POST' || path !== '/webhook') return send(res, 404, 'Not found');

  const raw = await readBody(req);
  if (!raw) return send(res, 413, 'Too large');

  const signature = req.headers['x-line-signature'];
  if (!validSignature(raw, signature)) {
    if (signature) health.webhook = '❌ Channel secret ไม่ตรงกับบอทตัวนี้';
    return send(res, 401, 'Unauthorized');
  }

  let events;
  try {
    events = JSON.parse(raw.toString('utf8')).events;
  } catch {
    return send(res, 400, 'Bad request');
  }
  if (!Array.isArray(events)) events = [];

  health.webhook = '✅ เชื่อมต่อแล้ว';
  send(res, 200, 'OK');
  const results = await Promise.allSettled(events.map(handleEvent));
  for (const r of results) if (r.status === 'rejected') console.error('Event error:', r.reason);
}

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch(err => {
    console.error('Server error:', err.message);
    if (!res.headersSent) send(res, 500, 'Error');
  });
});

if (!TOKEN) console.error('❌ ยังไม่ได้ใส่ MY_TOKEN — บอทจะตอบไม่ได้');

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`${SHOP} BOT 2027 running on port ${PORT}`));
