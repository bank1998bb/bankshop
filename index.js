'use strict';

/**
 * BANKSHOP LINE BOT — 2027 Edition
 * ต้องใช้ Node.js 18 ขึ้นไป และ express (ไม่ต้องใช้ axios แล้ว)
 *
 * ตั้งค่า Environment Variables บนโฮสต์ (ห้ามใส่ค่าจริงในไฟล์นี้):
 *   LINE_CHANNEL_ACCESS_TOKEN  = Channel access token (ออกใหม่)
 *   LINE_CHANNEL_SECRET        = Channel secret
 *   ADMIN_USER_ID              = userId ของแอดมิน (พิมพ์ "myid" หาบอทเพื่อดู)
 */

const crypto = require('crypto');
const express = require('express');

const TOKEN = (process.env.LINE_CHANNEL_ACCESS_TOKEN || '').trim();
const SECRET = (process.env.LINE_CHANNEL_SECRET || '').trim();
const ADMIN_USER_ID = (process.env.ADMIN_USER_ID || '').trim();

// ───────────── ตั้งค่าร้าน (แก้ตรงนี้ที่เดียว) ─────────────
const SHOP = 'BANKSHOP';

// หน้าตาบอท: 'text' = ข้อความธรรมดาแบบเดิม / 'card' = การ์ดดีไซน์ 2027
const STYLE = 'card';

// เอฟเฟกต์ "กำลังพิมพ์..." ก่อนตอบ (มิลลิวินาที) ใส่ 0 = ปิด
const TYPING_MS = 700;

// สีการ์ด: color = ปุ่มและราคา, ink = ตัวหนังสือหัวการ์ด, soft = พื้นหัวการ์ด
const AIS_THEME = { color: '#3F850C', ink: '#2F6409', soft: '#E9F7D8', color2: '#47890D' };
const TRUE_THEME = { color: '#D92532', ink: '#A81824', soft: '#FFE8EA', color2: '#DB2F48' };

// active: false = ปิดขาย / true = เปิดขาย
const PACKAGES = [
  { id: 'AIS300', name: 'AIS 300', price: 300, speed: '10 Mbps', data: '100 GB', validity: '30 วัน', tag: 'คุ้มค่า', ...AIS_THEME, active: true },
  { id: 'AIS350', name: 'AIS 350', price: 350, speed: '10 Mbps', data: 'ไม่อั้น ไม่ลดความเร็ว', validity: '30 วัน', tag: 'ไม่อั้น', ...AIS_THEME, active: true },
  { id: 'TRUE300', name: 'TRUE 300', price: 300, speed: '15 Mbps', data: '100 GB', validity: '30 วัน', tag: 'คุ้มค่า', ...TRUE_THEME, active: true },
  { id: 'TRUE350', name: 'TRUE 350', price: 350, speed: '15 Mbps', data: 'ไม่อั้น ไม่ลดความเร็ว', validity: '30 วัน', tag: 'ไม่อั้น', ...TRUE_THEME, active: true }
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
const recentOrders = new TtlMap(10 * MINUTE);  // กันส่งเบอร์เดิมซ้ำ
const lastOrder = new TtlMap(30 * MINUTE);     // ไว้บอกแอดมินเมื่อลูกค้าแก้เบอร์
const adminPings = new TtlMap(5 * MINUTE);     // กันแจ้งเตือนแอดมินรัว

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
  return lineApi('message/reply', { replyToken, messages });
}

async function notifyAdmin(text) {
  if (!ADMIN_USER_ID) {
    console.warn('ยังไม่ได้ตั้ง ADMIN_USER_ID — แอดมินจะไม่ได้รับแจ้งเตือน');
    return false;
  }
  return Boolean(await lineApi('message/push', { to: ADMIN_USER_ID, messages: [{ type: 'text', text }] }));
}

async function displayName(userId) {
  const profile = await lineApi(`profile/${userId}`);
  return (profile && profile.displayName) || 'ไม่ทราบชื่อ';
}

// ───────────── เวลาไทยและธีมปีใหม่ ─────────────
const thaiNow = () => new Date(Date.now() + 7 * 60 * MINUTE); // อ่านค่าด้วย getUTC* เท่านั้น

function seasonal() {
  const d = thaiNow();
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  if (month === 12 && day >= 20) {
    return `🎆 อีก ${32 - day} วัน ก้าวสู่ปี ${year + 1}`;
  }
  if (month === 1 && day <= 15) return `🎉 สวัสดีปีใหม่ ${year}`;
  return '';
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
const quick = actions => ({ items: actions.map(action => ({ type: 'action', action })) });

const mainQuick = () => quick([
  ...onSale.map(p => buyAction(p.name, p)),
  postback('👨‍💻 ติดต่อแอดมิน', 'a=admin')
]);

const say = (text, quickReply = mainQuick()) => ({ type: 'text', text, quickReply });

const row = (label, value) => ({
  type: 'box', layout: 'baseline', spacing: 'sm',
  contents: [
    { type: 'text', text: label, size: 'sm', color: '#64706A', flex: 3 },
    { type: 'text', text: value, size: 'sm', color: '#1F2937', weight: 'bold', flex: 5, wrap: true }
  ]
});

const gradient = (startColor, endColor, angle = '135deg') => ({ type: 'linearGradient', angle, startColor, endColor });

const badge = (text, p) => ({
  type: 'box', layout: 'vertical', flex: 0, cornerRadius: '20px', backgroundColor: '#FFFFFF',
  paddingTop: '3px', paddingBottom: '3px', paddingStart: '10px', paddingEnd: '10px',
  contents: [{ type: 'text', text, size: 'xs', color: p.ink, weight: 'bold' }]
});

const pill = (label, p) => ({
  type: 'box', layout: 'vertical', cornerRadius: '24px', paddingAll: '13px',
  background: gradient(p.color, p.color2, '90deg'),
  action: buyAction(label, p, `สมัคร ${p.name}`),
  contents: [{ type: 'text', text: label, align: 'center', color: '#FFFFFF', weight: 'bold', size: 'md' }]
});

function packageBubble(p) {
  return {
    type: 'bubble',
    size: 'kilo',
    header: {
      type: 'box', layout: 'vertical', paddingAll: '18px', spacing: 'sm',
      background: gradient(p.soft, '#FFFFFF'),
      contents: [
        { type: 'box', layout: 'horizontal', contents: [badge(p.tag, p), { type: 'filler' }] },
        { type: 'text', text: p.name, size: 'xl', color: p.ink, weight: 'bold' },
        {
          type: 'text', contents: [
            { type: 'span', text: String(p.price), size: '3xl', color: p.color, weight: 'bold' },
            { type: 'span', text: ` บาท / ${p.validity}`, size: 'sm', color: '#64706A' }
          ]
        }
      ]
    },
    body: {
      type: 'box', layout: 'vertical', spacing: 'md', paddingAll: '18px', backgroundColor: '#FFFFFF',
      contents: [row('🚀 ความเร็ว', p.speed), row('📶 เน็ต', p.data), row('🗓️ ใช้ได้', p.validity)]
    },
    footer: {
      type: 'box', layout: 'vertical', paddingAll: '14px', backgroundColor: '#FFFFFF',
      contents: [pill('เลือกแพ็กเกจนี้', p)]
    }
  };
}

// แถบขั้นตอน: เลือกแพ็กเกจ > ส่งเบอร์ > แอดมินทำรายการ
function stepper(step, p) {
  return {
    type: 'box', layout: 'horizontal', spacing: 'sm',
    contents: ['เลือกแพ็กเกจ', 'ส่งเบอร์', 'รอแอดมิน'].map((label, i) => ({
      type: 'box', layout: 'vertical', spacing: 'xs', flex: 1,
      contents: [
        { type: 'box', layout: 'vertical', height: '5px', cornerRadius: '3px', backgroundColor: i < step ? p.color : '#E5E7EB', contents: [{ type: 'filler' }] },
        { type: 'text', text: label, size: 'xxs', align: 'center', color: i < step ? p.ink : '#64706A', weight: i === step - 1 ? 'bold' : 'regular' }
      ]
    }))
  };
}

function statusCard({ p, step, title, rows, note, altText, quickReply }) {
  return {
    type: 'flex',
    altText,
    contents: {
      type: 'bubble',
      size: 'mega',
      header: {
        type: 'box', layout: 'vertical', paddingAll: '18px', spacing: 'lg',
        background: gradient(p.soft, '#FFFFFF', '180deg'),
        contents: [stepper(step, p), { type: 'text', text: title, size: 'lg', weight: 'bold', color: p.ink, wrap: true }]
      },
      body: {
        type: 'box', layout: 'vertical', spacing: 'md', paddingAll: '18px', backgroundColor: '#FFFFFF',
        contents: [
          ...rows,
          {
            type: 'box', layout: 'vertical', cornerRadius: '12px', paddingAll: '13px', backgroundColor: p.soft, margin: 'lg',
            contents: [{ type: 'text', text: note, size: 'sm', color: p.ink, weight: 'bold', align: 'center', wrap: true }]
          }
        ]
      }
    },
    quickReply
  };
}

function welcomeCard() {
  const festive = seasonal();
  return {
    type: 'flex',
    altText: `ยินดีต้อนรับสู่ ${SHOP}`,
    contents: {
      type: 'bubble',
      size: 'mega',
      body: {
        type: 'box', layout: 'vertical', paddingAll: '20px', spacing: 'sm',
        background: { ...gradient(AIS_THEME.soft, TRUE_THEME.soft, '90deg'), centerColor: '#FFFFFF', centerPosition: '50%' },
        contents: [
          { type: 'text', text: greeting(), size: 'sm', color: '#4B5563' },
          { type: 'text', text: SHOP, size: 'xxl', weight: 'bold', color: '#1F2937' },
          { type: 'text', text: 'เน็ตรายเดือน AIS และ TRUE', size: 'sm', color: '#4B5563', wrap: true },
          ...(festive ? [{ type: 'text', text: festive, size: 'md', weight: 'bold', color: TRUE_THEME.ink, margin: 'md', wrap: true }] : [])
        ]
      }
    }
  };
}

const packageCards = (list = onSale) => ({
  type: 'flex',
  altText: `แพ็กเกจ ${SHOP}: ${list.map(p => p.name).join(', ')}`.slice(0, 400),
  contents: { type: 'carousel', contents: list.map(packageBubble) },
  quickReply: mainQuick()
});

function packageText(list = onSale) {
  const brands = [...new Set(list.map(p => p.name.split(' ')[0]))];
  return brands.map(brand => [
    `📱 ${brand}`,
    ...list.filter(p => p.name.startsWith(brand)).map(p => `• ${p.name} — ${p.speed} / ${p.data} / ${p.validity}`)
  ].join('\n')).join('\n\n');
}

function packageMenu(list = onSale, intro = 'สนใจแพ็กเกจไหนครับ?') {
  if (STYLE === 'card') return [{ type: 'text', text: intro }, packageCards(list)];
  return [say(`${intro}\n\n${packageText(list)}\n\nกดปุ่มด้านล่าง หรือพิมพ์ชื่อแพ็กเกจที่ต้องการได้เลยครับ 👇`)];
}

function welcome() {
  if (STYLE === 'card') return [welcomeCard(), packageCards()];
  const festive = seasonal();
  return packageMenu(onSale, `${greeting()}\nยินดีต้อนรับสู่ ${SHOP}${festive ? `\n${festive}` : ''}`);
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
function askPhone(userId, p) {
  pending.set(userId, p.id);
  const quickReply = quick([postback('เปลี่ยนแพ็กเกจ', 'a=menu'), postback('ยกเลิก', 'a=cancel'), postback('👨‍💻 ติดต่อแอดมิน', 'a=admin')]);
  if (STYLE === 'card') {
    return statusCard({
      p, step: 2, quickReply,
      title: `${p.name} • ${p.price} บาท`,
      rows: [row('🚀 ความเร็ว', p.speed), row('📶 ปริมาณเน็ต', p.data), row('🗓️ ระยะเวลา', p.validity)],
      note: '📲 ส่งเบอร์โทรศัพท์ 10 หลักที่ต้องการสมัครได้เลยครับ',
      altText: `เลือก ${p.name} แล้ว ส่งเบอร์โทรศัพท์ 10 หลักได้เลยครับ`
    });
  }
  return say(
    `📱 แพ็กเกจ ${p.name}\n\n💰 ราคา ${p.price} บาท\n🚀 ความเร็ว ${p.speed}\n📶 ปริมาณเน็ต ${p.data}\n🗓️ ระยะเวลา ${p.validity}\n\nส่งเบอร์โทรศัพท์ 10 หลักที่ต้องการสมัครได้เลยครับ`,
    quickReply
  );
}

const askPackageFor = phone => say(
  `ได้รับเบอร์ ${prettyPhone(phone)} แล้วครับ\nต้องการสมัครแพ็กเกจไหนครับ?`,
  quick([...onSale.map(p => postback(p.name, `a=phone&p=${p.id}&t=${phone}`)), postback('ยกเลิก', 'a=cancel')])
);

async function takeOrder(event, userId, p, phone) {
  pending.delete(userId);
  const afterOrder = quick([buyAction('แก้เบอร์', p), postback('👨‍💻 ติดต่อแอดมิน', 'a=admin')]);
  const key = `${userId}:${p.id}:${phone}`;

  if (recentOrders.get(key)) {
    await reply(event.replyToken, say(`เบอร์ ${prettyPhone(phone)} รับไว้เรียบร้อยแล้วครับ ✅\nรอแอดมินทำรายการสักครู่นะครับ 🙏`, afterOrder));
    return;
  }
  recentOrders.set(key, true);
  const previous = lastOrder.get(userId);
  lastOrder.set(userId, `${p.name} เบอร์ ${phone}`);

  await reply(event.replyToken, STYLE === 'card'
    ? statusCard({
      p, step: 3, quickReply: afterOrder,
      title: 'ได้รับเบอร์เรียบร้อยแล้วครับ ✅',
      rows: [row('📱 แพ็กเกจ', p.name), row('📞 เบอร์', prettyPhone(phone)), row('💰 ราคา', `${p.price} บาท`)],
      note: 'รอแอดมินทำรายการสักครู่นะครับ 🙏',
      altText: 'ได้รับเบอร์เรียบร้อยแล้วครับ รอแอดมินทำรายการสักครู่นะครับ'
    })
    : say(
    `ได้รับเบอร์เรียบร้อยแล้วครับ ✅\n\n📱 แพ็กเกจ ${p.name}\n📞 เบอร์ ${prettyPhone(phone)}\n💰 ราคา ${p.price} บาท\n\nรอแอดมินทำรายการสักครู่นะครับ 🙏`,
    afterOrder
  ));

  const name = await displayName(userId);
  const sent = await notifyAdmin(
    `🔔 ลูกค้าส่งเบอร์แล้ว\n\nลูกค้า: ${name}\nแพ็กเกจ: ${p.name}\nเบอร์: ${phone}\nราคา: ${p.price} บาท${previous ? `\n\n⚠️ ก่อนหน้านี้ส่ง: ${previous}\nอาจเป็นการแก้เบอร์ เช็กกับลูกค้าก่อนทำรายการ` : ''}`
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
  if (phone && isOnlyPhone(text)) return reply(token, askPackageFor(phone));
  if (waiting && /^[+\d\s.-]{5,}$/.test(text)) {
    return reply(token, say('เบอร์ยังไม่ถูกต้องครับ 🙏 ขอเบอร์มือถือ 10 หลัก ขึ้นต้นด้วย 06, 08 หรือ 09 ครับ', quick([postback('ยกเลิก', 'a=cancel')])));
  }

  if (/^(สวัสดี|หวัดดี|ดีครับ|ดีค่ะ|เริ่ม|เมนู|menu|hi|hello)\s*(ครับ|คับ|ค่ะ|คะ|จ้า)?[\s!.]*$/i.test(text)) {
    return reply(token, ...welcome());
  }
  if (/แนะนำ|อันไหนดี|สมัคร|สนใจ|แพ[็]?[กค]เก[็]?จ|โปรโมชั่น|^โปร|ราคา/.test(text)) return reply(token, ...packageMenu());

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
  if (!SECRET || !signature) return false;
  const expected = crypto.createHmac('sha256', SECRET).update(rawBody).digest();
  const given = Buffer.from(signature, 'base64');
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

const app = express();
app.disable('x-powered-by');

app.get('/', (req, res) => res.send(`${SHOP} BOT 2027 RUNNING`));
app.get('/webhook', (req, res) => res.send('LINE WEBHOOK READY'));

app.post('/webhook', express.raw({ type: () => true, limit: '1mb' }), async (req, res) => {
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (!validSignature(raw, req.get('x-line-signature'))) return res.sendStatus(401);

  let events;
  try {
    events = JSON.parse(raw.toString('utf8')).events || [];
  } catch {
    return res.sendStatus(400);
  }

  res.json({ status: 'ok' });
  const results = await Promise.allSettled(events.map(handleEvent));
  for (const r of results) if (r.status === 'rejected') console.error('Event error:', r.reason);
});

if (!TOKEN) console.error('❌ ยังไม่ได้ตั้ง LINE_CHANNEL_ACCESS_TOKEN — บอทจะตอบไม่ได้');
if (!SECRET) console.error('❌ ยังไม่ได้ตั้ง LINE_CHANNEL_SECRET — webhook จะถูกปฏิเสธทั้งหมด');

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`${SHOP} BOT 2027 running on port ${PORT}`));
