import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { client, ok } from '@apps/dashboard/src/api.js';
import { useCommonWords, useSettingsView, useShell } from '@apps/dashboard/src/shell/hooks.js';
import { missingText } from '@apps/dashboard/src/lib/integrations.js';
import type { Integrations as IntegrationsData } from '@apps/dashboard/src/pages/settings/model.js';
import { useChange } from '@apps/dashboard/src/pages/settings/parts.js';
import { keyOf, queryOf } from './query.js';

// The state and the actions of a workspace's GitHub page.
export function useGithub(x: IntegrationsData) {
  const shell = useShell();
  const words = useCommonWords(x.code?.repos);
  const queryClient = useQueryClient();
  const change = useChange();
  const [busy, setBusy] = useState(false);
  const view = useSettingsView().workspace;
  const workspace = view || null;
  const KEY = keyOf(workspace);
  const put = (next: IntegrationsData) => queryClient.setQueryData(KEY, next);

  const chooseGithub = () =>
    change(async () => {
      const next = (await ok(client.api.settings.integrations.issues.github.$post(queryOf(workspace)))) as unknown as IntegrationsData;
      put(next);
      shell.toast(
        next.ready
          ? 'Listo: los issues son los de GitHub Issues. ronin toma trabajo desde el próximo tick.'
          : `Listo: los issues son los de GitHub Issues. Falta todavía ${missingText(next.missing)}.`,
      );
    });
  const stopIssues = () =>
    change(async () => {
      if (!confirm('¿Dejar de usar GitHub Issues? ronin no toma trabajo hasta que se elija otra integración de issues.')) return;
      put((await ok(client.api.settings.integrations.issues.remove.$post(queryOf(workspace)))) as unknown as IntegrationsData);
      shell.toast('Listo: sin integración de issues, ronin no toma trabajo.');
    });
  // Neither App nor token (#610): to choose again.
  const removeCode = () => {
    const what = x.code?.app ? `la GitHub App ${x.code.app.slug}` : x.code?.credential ? 'el token' : 'la App sin instalar';
    if (!confirm(`¿Quitar ${what}? ronin deja de trabajar en GitHub hasta que tenga una App o un token.`)) return;
    void change(async () => {
      const next = (await ok(client.api.settings.integrations.code.remove.$post(queryOf(workspace)))) as unknown as IntegrationsData;
      put(next);
      shell.toast(`Quitaste ${what}: elige una App o un token.`);
    });
  };
  const setToken = (el: HTMLInputElement) =>
    change(async () => {
      const token = el.value.trim();
      if (!token) return;
      el.disabled = true;
      const next = (await ok(client.api.settings.integrations.code.token.$post({ ...queryOf(workspace), json: { token } }))) as unknown as IntegrationsData;
      el.value = '';
      put(next);
      shell.toast(`Guardado: el código va con el token de ${next.code?.github?.login ?? 'GitHub'} desde ahora.`);
    });
  // ronin's GitHub App (#610): the manifest, posted to GitHub by the browser.
  const [appForm, setAppForm] = useState<{ owner: string; name: string; hooks: string } | null>(null);
  const createApp = () =>
    change(async () => {
      if (!appForm) return;
      const made = (await ok(client.api.settings.integrations.code.app.manifest.$post({ ...queryOf(workspace), json: appForm }))) as unknown as {
        action: string;
        manifest: string;
      };
      const form = document.createElement('form');
      form.method = 'post';
      form.action = made.action;
      const field = document.createElement('input');
      field.type = 'hidden';
      field.name = 'manifest';
      field.value = made.manifest;
      form.appendChild(field);
      document.body.appendChild(form);
      form.submit();
    });
  useEffect(() => {
    const back = new URLSearchParams(location.search);
    const outcome = back.get('app');
    if (!outcome) return;
    if (outcome === 'instalada') shell.toast(`Listo: ronin trabaja en GitHub como su App desde ahora.`);
    else shell.toast(`No se pudo terminar la GitHub App: ${back.get('motivo') ?? 'GitHub no respondió'}`);
    history.replaceState(null, '', location.pathname);
  }, [shell]);
  const test = async () => {
    setBusy(true);
    await queryClient.invalidateQueries({ queryKey: KEY });
    setBusy(false);
    shell.toast('Probado: lo de abajo es lo que respondió recién.');
  };

  return { words, busy, chooseGithub, stopIssues, removeCode, setToken, appForm, setAppForm, createApp, test };
}
