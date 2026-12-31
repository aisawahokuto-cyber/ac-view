/**
 * AC-View（愛沢北斗例規集）バックエンド
 * Google Apps Script + Google スプレッドシート
 *
 * セットアップ（詳細は README.md）:
 *  1. script.google.com で新規プロジェクトを作り、このファイルの内容を貼る
 *  2. プロジェクトの設定 > スクリプト プロパティ に ADMIN_TOKEN（推測されにくい長い文字列）を追加
 *  3. 関数 setup を一度実行してスプレッドシートを作成（実行ログにURLが出ます）
 *  4. デプロイ > 新しいデプロイ > ウェブアプリ
 *     - 次のユーザーとして実行: 自分
 *     - アクセスできるユーザー: 全員
 *  5. 発行されたURLを assets/config.js の apiUrl に設定
 *
 * 容量の目安:
 *  - スプレッドシートは1ファイルあたり最大1,000万セル。規則が数百〜数千件でも余裕があります。
 *  - ただし1セルは最大50,000文字のため、本文は45,000文字までに制限しています
 *    （自律憲章の全文でも約6,000文字程度です）。
 */

var SHEET_NAME = 'rules';
var HEADERS = ['id', 'title', 'reading', 'category', 'field', 'number',
  'promulgated', 'enforced', 'abolished', 'status', 'importance',
  'basis', 'amendments', 'body', 'updatedAt', 'versions'];
var MAX_BODY_CHARS = 45000;

function setup() {
  var ss = getSpreadsheet_();
  var sheet = getSheet_(ss);
  Logger.log('スプレッドシート: ' + ss.getUrl());
  Logger.log('シート「' + SHEET_NAME + '」の行数: ' + sheet.getLastRow());
  return ss.getUrl();
}

function getSpreadsheet_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('SPREADSHEET_ID');
  if (id) {
    try { return SpreadsheetApp.openById(id); } catch (e) { /* 作り直す */ }
  }
  var ss = SpreadsheetApp.create('AC-View 例規データ');
  props.setProperty('SPREADSHEET_ID', ss.getId());
  return ss;
}

function getSheet_(ss) {
  ss = ss || getSpreadsheet_();
  var sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) sheet = ss.insertSheet(SHEET_NAME);
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
    sheet.setFrozenRows(1);
  } else {
    // 既存シートに不足列（versions 等）があれば見出しを補う
    var current = sheet.getRange(1, 1, 1, Math.max(sheet.getLastColumn(), HEADERS.length)).getValues()[0];
    HEADERS.forEach(function (h, i) {
      if (current[i] !== h) sheet.getRange(1, i + 1).setValue(h);
    });
  }
  return sheet;
}

function readAll_() {
  var sheet = getSheet_();
  var last = sheet.getLastRow();
  if (last < 2) return [];
  var values = sheet.getRange(2, 1, last - 1, HEADERS.length).getValues();
  return values
    .filter(function (row) { return row[0]; })
    .map(function (row) {
      var rule = {};
      HEADERS.forEach(function (h, i) {
        var v = row[i];
        if (v instanceof Date) v = Utilities.formatDate(v, 'Asia/Tokyo', 'yyyy-MM-dd');
        rule[h] = v == null ? '' : String(v);
      });
      try { rule.versions = rule.versions ? JSON.parse(rule.versions) : []; }
      catch (e) { rule.versions = []; }
      return rule;
    });
}

function json_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function doGet(e) {
  var action = (e && e.parameter && e.parameter.action) || 'list';
  try {
    if (action === 'list') {
      // 公開用: 下書きは返さない
      var rules = readAll_().filter(function (r) { return r.status !== '下書き'; });
      return json_({ rules: rules });
    }
    if (action === 'get') {
      var id = e.parameter.id || '';
      var found = readAll_().filter(function (r) { return r.id === id && r.status !== '下書き'; })[0];
      return json_(found ? { rule: found } : { error: '規則が見つかりません' });
    }
    return json_({ error: '不明な action です' });
  } catch (err) {
    return json_({ error: String(err && err.message || err) });
  }
}

function checkToken_(token) {
  var expected = PropertiesService.getScriptProperties().getProperty('ADMIN_TOKEN');
  if (!expected) throw new Error('ADMIN_TOKEN が未設定です（スクリプト プロパティに設定してください）');
  if (!token || token !== expected) throw new Error('管理者トークンが正しくありません');
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    var payload = JSON.parse(e.postData.contents);
    checkToken_(payload.token);
    lock.waitLock(20000);

    if (payload.action === 'adminList') {
      return json_({ rules: readAll_() });
    }
    if (payload.action === 'upsert') {
      return json_({ rule: upsert_(payload.rule) });
    }
    if (payload.action === 'delete') {
      delete_(payload.id);
      return json_({ ok: true });
    }
    return json_({ error: '不明な action です' });
  } catch (err) {
    return json_({ error: String(err && err.message || err) });
  } finally {
    try { lock.releaseLock(); } catch (e2) { /* noop */ }
  }
}

function upsert_(rule) {
  if (!rule || !rule.title) throw new Error('規則名がありません');
  if (String(rule.body || '').length > MAX_BODY_CHARS) {
    throw new Error('本文が長すぎます（上限 ' + MAX_BODY_CHARS + ' 文字）。分割するか管理者に相談してください。');
  }
  if (!rule.id) rule.id = 'rule-' + Utilities.getUuid().slice(0, 8);
  rule.updatedAt = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');

  var sheet = getSheet_();
  var last = sheet.getLastRow();
  if (Array.isArray(rule.versions)) rule.versions = JSON.stringify(rule.versions);
  if (String(rule.versions || '').length > MAX_BODY_CHARS) {
    throw new Error('過去の条文（歴代条文）が長すぎます（上限 ' + MAX_BODY_CHARS + ' 文字）。');
  }
  var rowValues = HEADERS.map(function (h) { return rule[h] == null ? '' : String(rule[h]); });

  if (last >= 2) {
    var ids = sheet.getRange(2, 1, last - 1, 1).getValues();
    for (var i = 0; i < ids.length; i++) {
      if (String(ids[i][0]) === String(rule.id)) {
        sheet.getRange(i + 2, 1, 1, HEADERS.length).setNumberFormat('@').setValues([rowValues]);
        return rule;
      }
    }
  }
  sheet.appendRow(rowValues);
  return rule;
}

function delete_(id) {
  if (!id) throw new Error('id がありません');
  var sheet = getSheet_();
  var last = sheet.getLastRow();
  if (last < 2) return;
  var ids = sheet.getRange(2, 1, last - 1, 1).getValues();
  for (var i = ids.length - 1; i >= 0; i--) {
    if (String(ids[i][0]) === String(id)) sheet.deleteRow(i + 2);
  }
}
