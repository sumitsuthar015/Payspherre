import { createContext, useContext, useEffect, useState } from 'react';

const Context = createContext(null);
const translations = {
  'Home': 'होम', 'History': 'इतिहास', 'Rewards': 'रिवॉर्ड', 'Profile': 'प्रोफ़ाइल',
  'Notifications': 'सूचनाएँ', 'No notifications yet': 'अभी कोई सूचना नहीं', 'Recent activity': 'हाल की गतिविधि',
  'Bills & recharges': 'बिल और रिचार्ज', 'Money tools': 'पैसे के टूल', 'Request money': 'पैसे माँगें',
  'Split a bill': 'बिल बाँटें', 'Send money': 'पैसे भेजें', 'Bank accounts': 'बैंक खाते',
  'UPI & security': 'UPI और सुरक्षा', 'Manage UPI PIN': 'UPI PIN प्रबंधित करें',
  'AutoPay mandates': 'ऑटो-पे निर्देश', 'Scheduled payments': 'तय भुगतान', 'Help & support': 'सहायता',
  'Transaction history': 'लेन-देन इतिहास', 'Spending by category': 'श्रेणी के अनुसार खर्च',
  'Daily reports': 'दैनिक रिपोर्ट', 'Customers': 'ग्राहक', 'Staff': 'कर्मचारी', 'Audit log': 'ऑडिट लॉग',
  'Accounts': 'खाते', 'Available balance': 'उपलब्ध बैलेंस', 'Deposit requests': 'जमा अनुरोध',
  'Log in': 'लॉग इन', 'Log out': 'लॉग आउट', 'Register': 'रजिस्टर करें', 'Search': 'खोजें',
  'Preferences': 'प्राथमिकताएँ', 'Dark mode': 'डार्क मोड', 'Light mode': 'लाइट मोड',
  'PaySphere Demo Bank': 'PaySphere डेमो बैंक', 'Bank statement': 'बैंक स्टेटमेंट',
  'Refresh': 'रीफ़्रेश', 'Request a deposit': 'जमा अनुरोध करें',
  'App settings': 'ऐप सेटिंग्स', 'Appearance': 'दिखावट', 'Language': 'भाषा',
  'Light': 'लाइट', 'Dark': 'डार्क', 'System': 'सिस्टम', 'English': 'अंग्रेज़ी',
  'Hide amounts in activity': 'गतिविधि में राशि छिपाएँ', 'Reduce motion': 'एनिमेशन कम करें',
  'Device notifications': 'डिवाइस सूचनाएँ', 'Use your device theme': 'डिवाइस की थीम अपनाएँ',
  'Theme': 'थीम', 'Alerts need browser permission.': 'सूचनाओं के लिए ब्राउज़र अनुमति चाहिए।',
  'Mask amounts in transaction lists': 'लेन-देन सूची में राशि छिपाएँ',
  'Use simpler animations': 'कम एनिमेशन दिखाएँ', 'Show alerts while the app is open': 'ऐप खुला होने पर अलर्ट दिखाएँ',
  'This browser does not support device notifications.': 'यह ब्राउज़र डिवाइस सूचनाओं का समर्थन नहीं करता।',
};
const reverseTranslations = Object.fromEntries(Object.entries(translations).map(([en, hi]) => [hi, en]));
function translatePage(language) {
  const dict = language === 'hi' ? translations : reverseTranslations;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const text = node.nodeValue;
    const trimmed = text.trim();
    if (dict[trimmed]) node.nodeValue = text.replace(trimmed, dict[trimmed]);
  }
  for (const element of document.body.querySelectorAll('[placeholder], [title], [aria-label]')) {
    for (const attribute of ['placeholder', 'title', 'aria-label']) {
      const value = element.getAttribute(attribute);
      if (dict[value]) element.setAttribute(attribute, dict[value]);
    }
  }
}
export function SettingsProvider({ children }) {
  const [theme, setTheme] = useState(() => localStorage.getItem('paysphere-theme-v2') || 'light');
  const [language, setLanguage] = useState(() => localStorage.getItem('paysphere-language') || 'en');
  const [reduceMotion, setReduceMotion] = useState(() => localStorage.getItem('paysphere-reduce-motion') === 'true');
  const [deviceAlerts, setDeviceAlerts] = useState(() => localStorage.getItem('paysphere-device-alerts') === 'true');
  const [hideActivityAmounts, setHideActivityAmounts] = useState(() => localStorage.getItem('paysphere-hide-amounts') === 'true');
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => { document.documentElement.dataset.theme = theme === 'system' ? (media.matches ? 'dark' : 'light') : theme; };
    apply();
    if (theme === 'system') media.addEventListener('change', apply);
    localStorage.setItem('paysphere-theme-v2', theme);
    return () => media.removeEventListener('change', apply);
  }, [theme]);
  useEffect(() => { document.documentElement.dataset.reduceMotion = String(reduceMotion); localStorage.setItem('paysphere-reduce-motion', String(reduceMotion)); }, [reduceMotion]);
  useEffect(() => { localStorage.setItem('paysphere-device-alerts', String(deviceAlerts)); }, [deviceAlerts]);
  useEffect(() => { localStorage.setItem('paysphere-hide-amounts', String(hideActivityAmounts)); }, [hideActivityAmounts]);
  useEffect(() => {
    document.documentElement.lang = language;
    translatePage(language);
    localStorage.setItem('paysphere-language', language);
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === 'characterData') {
          const dict = language === 'hi' ? translations : reverseTranslations;
          const translated = dict[record.target.nodeValue.trim()];
          if (translated) record.target.nodeValue = record.target.nodeValue.replace(record.target.nodeValue.trim(), translated);
        } else if (record.type === 'attributes') {
          const dict = language === 'hi' ? translations : reverseTranslations;
          const value = record.target.getAttribute(record.attributeName);
          if (dict[value]) record.target.setAttribute(record.attributeName, dict[value]);
        } else {
          for (const node of record.addedNodes) {
            if (node.nodeType === Node.TEXT_NODE) {
              const dict = language === 'hi' ? translations : reverseTranslations;
              if (dict[node.nodeValue.trim()]) node.nodeValue = node.nodeValue.replace(node.nodeValue.trim(), dict[node.nodeValue.trim()]);
            } else if (node.nodeType === Node.ELEMENT_NODE) translatePage(language);
          }
        }
      }
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['placeholder', 'title', 'aria-label'] });
    return () => observer.disconnect();
  }, [language]);
  return <Context.Provider value={{ theme, language, setTheme, setLanguage, reduceMotion, setReduceMotion, deviceAlerts, setDeviceAlerts, hideActivityAmounts, setHideActivityAmounts }}>{children}</Context.Provider>;
}
export function useSettings() {
  const value = useContext(Context);
  if (!value) throw new Error('useSettings must be inside SettingsProvider');
  return value;
}
export function AppSettings() {
  const { theme, setTheme, language, setLanguage, reduceMotion, setReduceMotion,
    deviceAlerts, setDeviceAlerts, hideActivityAmounts, setHideActivityAmounts } = useSettings();
  const [message, setMessage] = useState('');
  const enableAlerts = async (enabled) => {
    setMessage('');
    if (!enabled) { setDeviceAlerts(false); return; }
    if (!('Notification' in window)) { setMessage('This browser does not support device notifications.'); return; }
    try {
      const permission = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
      if (permission === 'granted') setDeviceAlerts(true);
      else setMessage('Alerts need browser permission.');
    } catch { setMessage('Alerts need browser permission.'); }
  };
  return <div className="settings-panel">
    <section className="setting-group">
      <div className="setting-title">
        <b>Appearance</b>
        <small>{theme === 'system' ? 'Use your device theme' : 'Theme'}</small>
      </div>
      <div className="setting-choices" role="group" aria-label="Theme">
        {[['light', 'Light'], ['dark', 'Dark'], ['system', 'System']].map(([value, label]) => (
          <button
            type="button"
            key={value}
            aria-pressed={theme === value}
            className={theme === value ? 'setting-seg active' : 'setting-seg'}
            onClick={() => setTheme(value)}
          >
            {label}
          </button>
        ))}
      </div>
    </section>
    <section className="setting-group">
      <div className="setting-title">
        <b>Language</b>
      </div>
      <div className="setting-choices" role="group" aria-label="Language">
        {[['en', 'English'], ['hi', 'हिन्दी']].map(([value, label]) => (
          <button
            type="button"
            key={value}
            aria-pressed={language === value}
            className={language === value ? 'setting-seg active' : 'setting-seg'}
            onClick={() => setLanguage(value)}
          >
            {label}
          </button>
        ))}
      </div>
    </section>
    <label className="setting-toggle">
      <span className="setting-copy">
        <b>Hide amounts in activity</b>
        <small>Mask amounts in transaction lists</small>
      </span>
      <input className="setting-switch" type="checkbox" role="switch" checked={hideActivityAmounts} onChange={(e) => setHideActivityAmounts(e.target.checked)} />
    </label>
    <label className="setting-toggle">
      <span className="setting-copy">
        <b>Reduce motion</b>
        <small>Use simpler animations</small>
      </span>
      <input className="setting-switch" type="checkbox" role="switch" checked={reduceMotion} onChange={(e) => setReduceMotion(e.target.checked)} />
    </label>
    <label className="setting-toggle">
      <span className="setting-copy">
        <b>Device notifications</b>
        <small>Show alerts while the app is open</small>
      </span>
      <input className="setting-switch" type="checkbox" role="switch" checked={deviceAlerts} onChange={(e) => enableAlerts(e.target.checked)} />
    </label>
    {message && <small className="error setting-msg" role="status">{message}</small>}
  </div>;
}
