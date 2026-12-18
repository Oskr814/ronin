import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
import { LiveChat } from './chat/LiveChat.js';
import { startProto } from './proto/main.js';

// The chat in an iframe over a page (public/loader.js): a live preview's
// (#752, #1084), the conversation of its issue and PR; or, when the page
// around says so (?api=), a spec's prototype's (#931).
const asked = new URLSearchParams(location.search).get('api') ?? '';

if (/^\/api\/spec\/[\w-]+\/prototypes\/\d+\/live$/.test(asked)) startProto(asked);
else createRoot(document.getElementById('root')!).render(createElement(LiveChat));
