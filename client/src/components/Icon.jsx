const PATHS = {
  home: 'M4 11l8-7 8 7v9h-5v-6H9v6H4z',
  history: 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6',
  gift: 'M4 10h16v10H4zM3 7h18v3H3zM12 7v13M12 7C9 7 7 3 9.500 3S12 7 12 7s0-4 2.500-4S15 7 12 7',
  user: 'M12 12a4 4 0 100-8 4 4 0 000 8zM5 20c0-4 3-6 7-6s7 2 7 6',
  phone: 'M7 3h10v18H7zM11 18h2',
  bank: 'M3 9l9-5 9 5zM6 10v7M10 10v7M14 10v7M18 10v7M3 20h18',
  swap: 'M4 9h15l-4-4M20 15H5l4 4',
  at: 'M16 12a4 4 0 11-8 0 4 4 0 018 0zm0 0v2a2.500 2.500 0 005 0v-2a9 9 0 10-4 7.500',
  scan: 'M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M8 8h3v3H8zM13 13h3v3h-3zM13 8h3M8 13v3',
  bolt: 'M13 3L5 14h6l-1 7 8-11h-6z',
  car: 'M4 16v-5l2-5h12l2 5v5zM4 11h16M7 16v3M17 16v3',
  wifi: 'M4 14h16v6H4zM8 17h.01M12 14V9M8.500 7a5 5 0 017 0',
  down: 'M12 4v15M6 13l6 6 6-6',
  up: 'M12 20V5M6 11l6-6 6 6',
  alert: 'M12 3a9 9 0 100 18 9 9 0 000-18zM12 7v6M12 16.500h.01',
  bell: 'M6 16v-5a6 6 0 0112 0v5l2 2H4zM10 21h4',
  people: 'M16 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2M10 11a4 4 0 100-8 4 4 0 000 8zM20 21v-2a4 4 0 00-3-3.870M16 3.130a4 4 0 010 7.750',
  calendar: 'M8 3v4M16 3v4M4 9h16M5 5h14a1 1 0 011 1v13H4V6a1 1 0 011-1zM8 13h3M8 16h3',
  qr: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 18h2v2h-2zM18 14h2M14 18v2',
  pin: 'M3 6h18v12H3zM7 10h.01M12 10h.01M17 10h.01M8 14h8',
  repeat: 'M5 11a7 7 0 0112-4l2 2M19 4v5h-5M19 13a7 7 0 01-12 4l-2-2M5 20v-5h5',
  shield: 'M12 3l8 3v6c0 5-3.500 8-8 9-4.500-1-8-4-8-9V6z',
  help: 'M12 3a9 9 0 100 18 9 9 0 000-18zM9.500 9.500a2.500 2.500 0 115 0c0 1.500-2.500 2-2.500 3.500M12 17h.01',
  next: 'M9 5l7 7-7 7',
  back: 'M19 12H5M11 6l-6 6 6 6',
  check: 'M12 3l8 3v6c0 5-3.500 8-8 9-4.500-1-8-4-8-9V6zM8.500 12l2.500 2.500 4.500-5',
  cash: 'M3 7h18v10H3zM12 14a2 2 0 100-4 2 2 0 000 4z',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 9h.01',
  torch: 'M8 3h8v4l-2 3v11h-4V10L8 7zM8 7h8M12 12v2',
  search: 'M11 18a7 7 0 100-14 7 7 0 000 14zM16 16l5 5',
  tv: 'M4 5h16v11H4zM9 20h6M12 16v4',
  drop: 'M12 3s6 7 6 11a6 6 0 01-12 0c0-4 6-11 6-11z',
  lock: 'M6 11h12v9H6zM8 11V8a4 4 0 018 0v3',
  spark: 'M12 3l1.8 5.2L19 10l-5.200 1.800L12 17l-1.800-5.200L5 10l5.200-1.800zM19 16l.8 2.200L22 19l-2.200.8L19 22l-.8-2.200L16 19l2.200-.8z',
  send: 'M21 3L10 14M21 3l-7 18-4-7-7-4z',
  bills: 'M5 3l2 1.500L9 3l2 1.500L13 3l2 1.500L17 3l2 1.500V21l-2-1.500L15 21l-2-1.500L11 21l-2-1.500L7 21l-2-1.500zM9 9h6M9 13h6',
  activity: 'M3 12h4l3-7 4 14 3-7h4',
  eye: 'M2 12s4-6 10-6 10 6 10 6-4 6-10 6S2 12 2 12zM15 12a3 3 0 11-6 0 3 3 0 016 0z',
  sliders: 'M4 6h9M17 6h3M4 12h3M11 12h9M4 18h9M17 18h3M13 4v4M7 10v4M13 16v4',
  plus: 'M12 5v14M5 12h14',
  close: 'M6 6l12 12M18 6L6 18',
};

export default function Icon({ name }) {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}
