import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
import { LiveChat } from './chat/LiveChat.js';
import { ProtoChat } from './proto/ProtoChat.js';

// The chat in an iframe over a page (public/loader.js): the conversation of
// the issue and its PR, over a live preview (#752, #1084) or, when the page
// around says so (?api=), over a prototype of its spec (#931)
// or of a request (#1467).
const params = new URLSearchParams(location.search);
const api = params.get('api') ?? '';
const proto = /^\/api\/(spec\/[\w-]+|portal\/requests\/\d+)\/prototypes\/\d+\/live$/.test(api);

createRoot(document.getElementById('root')!).render(
  proto ? createElement(ProtoChat, { api, shownVersion: Number(params.get('v') ?? '0') }) : createElement(LiveChat),
);
