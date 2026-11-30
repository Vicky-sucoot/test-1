// 法規依據文字 → 結構化連結（原創題與官方題共用）
// 法規名稱 → 全國法規資料庫 pcode（查核日 2026-11-27 下載條文核對）
export const LAW_PCODE = {
  '信託法': 'I0020024',
  '信託業法施行細則': 'G0310028',
  '信託業法': 'G0310027',
  '保險法': 'G0390002',
  '保險業務員管理規則': 'G0390016',
  '金融消費者保護法': 'G0380226',
  '個人資料保護法': 'I0050021',
  '證券交易法': 'G0400001',
  '證券商負責人與業務人員管理規則': 'G0400020',
  '洗錢防制法': 'G0380131',
  '存款保險條例': 'G0380039',
  '銀行法': 'G0380001',
  '金融科技發展與創新實驗條例': 'G0380254',
  '所得稅法': 'G0340003',
  '遺產及贈與稅法': 'G0340072',
  '土地稅法': 'G0340096',
  '房屋稅條例': 'G0340102',
  '不動產證券化條例': 'G0380169',
  '金融資產證券化條例': 'G0380122',
  '所得基本稅額條例': 'G0340115',
  '納稅者權利保護法': 'G0340142',
  '信託業營運範圍受益權轉讓限制風險揭露及行銷訂約管理辦法': 'G0380204',
  '信託資金集合管理運用管理辦法': 'G0310034',
  '證券投資信託及顧問法': 'G0400121',
  '電子支付機構管理條例': 'G0380237',
  '保險業招攬及核保理賠辦法': 'G0390042',
  '投資型保險投資管理辦法': 'G0390048',
  '金融服務業確保金融商品或服務適合金融消費者辦法': 'G0380229',
  '銀行業辦理外匯業務管理辦法': 'G0450011',
  '土地登記規則': 'D0060003',
  '民法': 'B0000001',
  '信託業設立標準': 'G0310029',
  '共同信託基金管理辦法': 'G0310035',
  '信託業辦理政黨政治團體財產信託公告辦法': 'G0310030',
  '信託業內部控制及稽核制度實施辦法': 'G0310031',
  '銀行分支機構兼營信託業務管理辦法': 'G0310033',
};
const OTHER_SOURCES = {
  '人壽保險單示範條款': 'https://www.lia-roc.org.tw/',
};


export function lawRefs(text) {
  return text.split('；').map((s) => s.trim()).filter(Boolean).map((t) => {
    const names = Object.keys(LAW_PCODE).sort((a, b) => b.length - a.length);
    const name = names.find((n) => t.startsWith(n));
    if (name) {
      const m = t.slice(name.length).match(/^第([\d-]+)條/);
      const url = `https://law.moj.gov.tw/LawClass/LawAll.aspx?pcode=${LAW_PCODE[name]}`;
      return { text: t, law: name, article: m ? m[1] : null, url };
    }
    const other = Object.keys(OTHER_SOURCES).find((n) => t.startsWith(n));
    return { text: t, law: other || t, article: null, url: other ? OTHER_SOURCES[other] : null };
  });
}
