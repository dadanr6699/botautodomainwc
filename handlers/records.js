const { Markup } = require('telegraf');
const db = require('../db');
const cf = require('../cloudflare');
const utils = require('../utils');

const PAGE_SIZE = 6;

async function showRecords(ctx, zoneId, page = 0) {
  page = Math.max(0, parseInt(page, 10) || 0);
  const user = db.getUser(ctx.from.id);

  const recsRes = await cf.getRecords(user, zoneId, 'A');
  if (!recsRes.success) {
    const text = `❌ <b>Gagal memuat record DNS:</b>\n<code>${utils.escapeHtml(recsRes.error)}</code>`;
    const kb = Markup.inlineKeyboard([[Markup.button.callback('↩️ Dashboard Utama', 'menu_home')]]);
    if (ctx.callbackQuery) return ctx.editMessageText(text, { parse_mode: 'HTML', ...kb });
    return ctx.reply(text, { parse_mode: 'HTML', ...kb });
  }

  const records = recsRes.records || [];
  const totalPages = Math.ceil(records.length / PAGE_SIZE) || 1;
  const startIdx = page * PAGE_SIZE;
  const pageRecords = records.slice(startIdx, startIdx + PAGE_SIZE);

  const textLines = [
    '📖 <b>Daftar DNS Record (Type A)</b>',
    '',
    `<blockquote>🌐 <b>Domain:</b> <b>${utils.escapeHtml(user.selected_zone_name || zoneId)}</b>`,
    `📊 <b>Total:</b> <b>${records.length}</b> record(s) — Halaman <b>${page + 1}/${totalPages}</b></blockquote>`,
    ''
  ];

  if (records.length === 0) {
    textLines.push('<i>Belum ada A Record yang dibuat pada domain ini.</i>');
  } else {
    textLines.push('<i>Pilih record untuk melihat detail, edit nama/IP, ubah proxy, atau hapus:</i>');
  }

  const buttons = [];
  for (const r of pageRecords) {
    const proxiedIcon = r.proxied ? '🟠' : '⚪';
    let label = `${proxiedIcon} ${r.name} ➔ ${r.content}`;
    if (label.length > 50) {
      label = `${proxiedIcon} ${r.name.slice(0, 22)}... ➔ ${r.content}`;
    }
    buttons.push([
      Markup.button.callback(label, `rec_view:${r.id}`)
    ]);
  }

  // Navigation row
  const navRow = [];
  if (page > 0) {
    navRow.push(Markup.button.callback('◀️ Sebelumnya', `dom_records:${zoneId}:${page - 1}`));
  }
  if (page + 1 < totalPages) {
    navRow.push(Markup.button.callback('Berikutnya ▶️', `dom_records:${zoneId}:${page + 1}`));
  }
  if (navRow.length > 0) {
    buttons.push(navRow);
  }

  buttons.push([
    Markup.button.callback('⚪ Tambah DNS Only', `dom_add_sub:${zoneId}:0`),
    Markup.button.callback('🟠 Tambah Proxy Orange', `dom_add_sub:${zoneId}:1`)
  ]);

  const kb = Markup.inlineKeyboard(buttons);
  if (ctx.callbackQuery) {
    return utils.safeEdit(ctx, textLines.join('\n'), { parse_mode: 'HTML', ...kb });
  } else {
    return ctx.reply(textLines.join('\n'), { parse_mode: 'HTML', ...kb });
  }
}

async function showRecordDetail(ctx, recordId) {
  const user = db.getUser(ctx.from.id);
  const zoneId = user.selected_zone_id;
  if (!zoneId) {
    return ctx.answerCbQuery('Pilih domain terlebih dahulu!', { show_alert: true });
  }
  const res = await cf.cfRequest(user, 'GET', `/dns_records/${recordId}`, null, zoneId);

  if (!res.success || !res.result) {
    return ctx.answerCbQuery('Record tidak ditemukan atau sudah dihapus!', { show_alert: true });
  }

  const r = res.result;
  const proxiedText = r.proxied ? '🟠 Aktif (Proxied CDN)' : '⚪ Mati (DNS Only)';
  const text = [
    '📋 <b>Detail DNS Record A</b>',
    '',
    '<blockquote>🌐 <b>Hostname:</b> <code>' + utils.escapeHtml(r.name) + '</code>',
    `📍 <b>IP Target:</b> <code>${r.content}</code>`,
    `☁️ <b>Proxy:</b> ${proxiedText}`,
    `⏱️ <b>TTL:</b> ${r.ttl} detik`,
    `🆔 <b>Record ID:</b> <code>${r.id}</code></blockquote>`
  ].join('\n');

  const kb = Markup.inlineKeyboard([
    [
      Markup.button.callback('✏️ Edit Nama', `rec_edit_name:${r.id}`),
      Markup.button.callback('✏️ Edit IP', `rec_edit_ip:${r.id}`)
    ],
    [Markup.button.callback(r.proxied ? '⚪ Matikan Proxy (DNS Only)' : '🟠 Aktifkan Proxy Orange', `rec_toggle_proxy:${r.id}`)],
    [Markup.button.callback('🗑️ Hapus Record Ini', `rec_del:${r.id}`)],
    [Markup.button.callback('↩️ Kembali ke Daftar', `dom_records:${zoneId}:0`)]
  ]);

  return utils.safeEdit(ctx, text, { parse_mode: 'HTML', ...kb });
}

async function confirmDeleteRecord(ctx, recordId) {
  const user = db.getUser(ctx.from.id);
  const zoneId = user.selected_zone_id;
  if (!zoneId) {
    return ctx.answerCbQuery('Pilih domain terlebih dahulu!', { show_alert: true });
  }
  const res = await cf.cfRequest(user, 'GET', `/dns_records/${recordId}`, null, zoneId);
  const r = res.result || {};

  const text = [
    '⚠️ <b>Konfirmasi Hapus Record</b>',
    '',
    `<blockquote>Apakah Anda yakin ingin menghapus record <code>${utils.escapeHtml(r.name || recordId)}</code>?\n<i>Tindakan ini tidak dapat dibatalkan.</i></blockquote>`
  ].join('\n');

  const kb = Markup.inlineKeyboard([
    [Markup.button.callback('🗑️ Ya, Hapus Permanen', `rec_dodel:${recordId}`)],
    [Markup.button.callback('❌ Batalkan', `rec_view:${recordId}`)]
  ]);

  return utils.safeEdit(ctx, text, { parse_mode: 'HTML', ...kb });
}

async function executeDeleteRecord(ctx, recordId) {
  const user = db.getUser(ctx.from.id);
  const zoneId = user.selected_zone_id;
  if (!zoneId) {
    return ctx.answerCbQuery('Pilih domain terlebih dahulu!', { show_alert: true });
  }
  const res = await cf.deleteRecord(user, zoneId, recordId);

  if (res.success) {
    await ctx.answerCbQuery('🗑️ Record berhasil dihapus!', { show_alert: false });
    return showRecords(ctx, zoneId, 0);
  } else {
    return ctx.answerCbQuery(`❌ Gagal: ${res.error}`, { show_alert: true });
  }
}

async function startEditName(ctx, recordId) {
  const user = db.getUser(ctx.from.id);
  const zoneId = user.selected_zone_id;
  if (!zoneId) return ctx.answerCbQuery('Pilih domain terlebih dahulu!', { show_alert: true });
  const res = await cf.cfRequest(user, 'GET', `/dns_records/${recordId}`, null, zoneId);
  if (!res.success || !res.result) {
    return ctx.answerCbQuery('Record tidak ditemukan atau sudah dihapus!', { show_alert: true });
  }
  const r = res.result;
  db.setUserState(ctx.from.id, 'awaiting_edit_name', { zoneId, recordId, domain: user.selected_zone_name });
  await ctx.answerCbQuery();
  return ctx.reply(
    [
      '✏️ <b>Edit Nama DNS Record</b>',
      '',
      '<blockquote>🌐 <b>Nama Saat Ini:</b>',
      `<code>${utils.escapeHtml(r.name)}</code></blockquote>`,
      '',
      '<i>Ketik nama baru (boleh subdomain singkat atau nama lengkap).</i>',
      `<i>Contoh: <code>vpn</code> atau <code>vpn.${utils.escapeHtml(user.selected_zone_name)}</code></i>`
    ].join('\n'),
    { parse_mode: 'HTML', ...require('../keyboards').cancelKeyboard() }
  );
}

async function handleEditNameInput(ctx, user, text) {
  const tempData = user.temp_data ? JSON.parse(user.temp_data) : {};
  const { zoneId, recordId } = tempData;
  const domain = tempData.domain || user.selected_zone_name;
  const backKb = require('../keyboards').cancelKeyboard();

  let fqdn = text.trim().toLowerCase().replace(/\.$/, '');
  if (!fqdn) return ctx.reply('⚠️ Nama tidak boleh kosong.', { parse_mode: 'HTML', ...backKb });
  if (fqdn !== domain && !fqdn.endsWith('.' + domain)) fqdn = `${fqdn}.${domain}`;
  if (!utils.isValidSubdomain(fqdn)) {
    return ctx.reply('⚠️ <b>Format nama tidak valid!</b>\nHanya huruf kecil, angka, titik, dan strip.', { parse_mode: 'HTML', ...backKb });
  }

  const cur = await cf.cfRequest(user, 'GET', `/dns_records/${recordId}`, null, zoneId);
  if (!cur.success || !cur.result) {
    db.clearUserState(ctx.from.id);
    return ctx.reply('❌ Record tidak ditemukan atau sudah dihapus.', { parse_mode: 'HTML', ...backKb });
  }
  const r = cur.result;
  if (r.name.toLowerCase() === fqdn) {
    db.clearUserState(ctx.from.id);
    return ctx.reply('ℹ️ Nama tidak berubah.', { parse_mode: 'HTML' });
  }

  const dup = await cf.findRecord(user, zoneId, fqdn, 'A');
  if (dup.success && dup.record && dup.record.id !== recordId) {
    return ctx.reply(`⚠️ <code>${utils.escapeHtml(fqdn)}</code> sudah dipakai record lain.\nKirim nama lain atau /cancel.`, { parse_mode: 'HTML', ...backKb });
  }

  const up = await cf.updateRecord(user, zoneId, recordId, fqdn, r.content, 'A', !!r.proxied, r.ttl);
  db.clearUserState(ctx.from.id);
  if (!up.success) {
    return ctx.reply(`❌ <b>Gagal edit nama:</b>\n<code>${utils.escapeHtml(up.error)}</code>`, { parse_mode: 'HTML', ...backKb });
  }
  return ctx.reply(
    `✅ <b>Nama record diperbarui!</b>\n\n<blockquote><code>${utils.escapeHtml(r.name)}</code> ➔ <code>${utils.escapeHtml(fqdn)}</code></blockquote>`,
    {
      parse_mode: 'HTML',
      ...Markup.inlineKeyboard([
        [Markup.button.callback('📋 Detail Record', `rec_view:${recordId}`)],
        [Markup.button.callback('↩️ Daftar Records', `dom_records:${zoneId}:0`)]
      ])
    }
  );
}

async function startEditIp(ctx, recordId) {
  const user = db.getUser(ctx.from.id);
  const zoneId = user.selected_zone_id;
  if (!zoneId) return ctx.answerCbQuery('Pilih domain terlebih dahulu!', { show_alert: true });
  const res = await cf.cfRequest(user, 'GET', `/dns_records/${recordId}`, null, zoneId);
  if (!res.success || !res.result) {
    return ctx.answerCbQuery('Record tidak ditemukan atau sudah dihapus!', { show_alert: true });
  }
  const r = res.result;
  db.setUserState(ctx.from.id, 'awaiting_edit_ip', { zoneId, recordId });
  await ctx.answerCbQuery();
  return ctx.reply(
    [
      '✏️ <b>Edit IP DNS Record</b>',
      '',
      '<blockquote>🌐 <b>Hostname:</b>',
      `<code>${utils.escapeHtml(r.name)}</code>`,
      `📍 <b>IP Saat Ini:</b> <code>${r.content}</code></blockquote>`,
      '',
      '<i>Ketik alamat IPv4 publik baru.</i>',
      '<i>Contoh: <code>103.25.44.12</code></i>'
    ].join('\n'),
    { parse_mode: 'HTML', ...require('../keyboards').cancelKeyboard() }
  );
}

async function handleEditIpInput(ctx, user, text) {
  const tempData = user.temp_data ? JSON.parse(user.temp_data) : {};
  const { zoneId, recordId } = tempData;
  const cleanIp = text.trim();
  const backKb = require('../keyboards').cancelKeyboard();

  if (!utils.isValidIPv4(cleanIp) || utils.isPrivateIPv4(cleanIp)) {
    return ctx.reply('⚠️ <b>IPv4 publik tidak valid!</b>\nKirim ulang IP yang benar atau /cancel.', { parse_mode: 'HTML', ...backKb });
  }

  const cur = await cf.cfRequest(user, 'GET', `/dns_records/${recordId}`, null, zoneId);
  if (!cur.success || !cur.result) {
    db.clearUserState(ctx.from.id);
    return ctx.reply('❌ Record tidak ditemukan atau sudah dihapus.', { parse_mode: 'HTML', ...backKb });
  }
  const r = cur.result;
  const up = await cf.updateRecord(user, zoneId, recordId, r.name, cleanIp, 'A', !!r.proxied, r.ttl);
  db.clearUserState(ctx.from.id);
  if (!up.success) {
    return ctx.reply(`❌ <b>Gagal edit IP:</b>\n<code>${utils.escapeHtml(up.error)}</code>`, { parse_mode: 'HTML', ...backKb });
  }
  return ctx.reply(
    `✅ <b>IP record diperbarui!</b>\n\n<blockquote>🌐 <code>${utils.escapeHtml(r.name)}</code>\n📍 <code>${r.content}</code> ➔ <code>${cleanIp}</code></blockquote>`,
    {
      parse_mode: 'HTML',
      ...Markup.inlineKeyboard([
        [Markup.button.callback('📋 Detail Record', `rec_view:${recordId}`)],
        [Markup.button.callback('↩️ Daftar Records', `dom_records:${zoneId}:0`)]
      ])
    }
  );
}

async function toggleProxy(ctx, recordId) {
  const user = db.getUser(ctx.from.id);
  const zoneId = user.selected_zone_id;
  if (!zoneId) return ctx.answerCbQuery('Pilih domain terlebih dahulu!', { show_alert: true });
  const cur = await cf.cfRequest(user, 'GET', `/dns_records/${recordId}`, null, zoneId);
  if (!cur.success || !cur.result) {
    return ctx.answerCbQuery('Record tidak ditemukan atau sudah dihapus!', { show_alert: true });
  }
  const r = cur.result;
  const proxied = !r.proxied;
  const ttl = proxied ? 1 : 120;
  const up = await cf.updateRecord(user, zoneId, recordId, r.name, r.content, 'A', proxied, ttl);
  if (!up.success) {
    return ctx.answerCbQuery(`❌ Gagal: ${up.error}`, { show_alert: true });
  }
  await ctx.answerCbQuery(proxied ? '🟠 Proxy Orange aktif' : '⚪ DNS Only aktif');
  return showRecordDetail(ctx, recordId);
}

module.exports = {
  showRecords,
  showRecordDetail,
  confirmDeleteRecord,
  executeDeleteRecord,
  startEditName,
  handleEditNameInput,
  startEditIp,
  handleEditIpInput,
  toggleProxy
};
