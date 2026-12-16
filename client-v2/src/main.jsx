import React from 'react';
import { createRoot } from 'react-dom/client';
import { AuthProvider } from './auth.jsx';
import App from './App.jsx';
import MobileApp from './components/MobileApp.jsx';
import useLayout, { markQrVisit } from './lib/layout.js';
import PackingList from './components/PackingList.jsx';
import ScanPage from './components/ScanPage.jsx';
import './styles.css';

// A report opened in its own tab (?packing=<jobId>) renders on its own,
// without the app shell, so it prints as a clean A4 page.
const params = new URLSearchParams(window.location.search);
const packingJob = params.get('packing');
if (packingJob) document.body.classList.add('is-report');
// QR labels open the check-out page on its own: ?scan=<kitId> for a box,
// ?item=<equipmentId> for a single item.
const scanKit = params.get('scan');
const scanItem = params.get('item');
// Anything reached from a QR label is on a phone: the scan page, its
// sign-in, and the app itself if they go on into it (?layout=mobile).
if (scanKit || scanItem || params.get('layout') === 'mobile') {
  markQrVisit();
  document.body.classList.add('is-qr');
}

// Phones get the field layout, everything else the planning layout; each
// can switch to the other (see lib/layout.js).
function Root() {
  const layout = useLayout();
  return layout.layout === 'mobile' ? <MobileApp layout={layout} /> : <App layout={layout} />;
}

// Installable as a phone app (see public/sw.js). Production only: in dev
// a service worker would get in the way of hot reload.
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`, { scope: import.meta.env.BASE_URL }).catch(() => {});
  });
}

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <AuthProvider>
      {packingJob ? <PackingList jobId={packingJob} />
        : scanKit ? <ScanPage kitId={scanKit} />
        : scanItem ? <ScanPage itemId={scanItem} />
        : <Root />}
    </AuthProvider>
  </React.StrictMode>
);
