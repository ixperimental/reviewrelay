import React, { useEffect, useRef, useState } from 'react';
import ForgeReconciler, {
  Button,
  Form,
  Text,
  useProductContext,
} from '@forge/react';
import { invoke, view } from '@forge/bridge';

// UI Kit latest (render: native) PR-action modal.
// Host (Bitbucket) renders this component inside its modal chrome when the
// "Request cross-family review" menu item is clicked; onClose is host-driven
// via the bridge `view.close()` call below (no local open-state needed).
// Backend work goes through the resolver function `runReview` (resolver-fn),
// which enforces cross-family selection and fails closed on unknown builders.

function workspaceSlugFromLocation(location) {
  if (!location || typeof location !== 'string') return null;
  try {
    const u = new URL(location);
    const parts = u.pathname.split('/').filter(Boolean);
    if (parts.length >= 2 && parts[0]) return parts[0];
  } catch (e) {
    /* fall through to regex */
  }
  const m = location.match(/bitbucket\.org\/([^/]+)\//i);
  return m ? m[1] : null;
}

function contextPayload(context) {
  const ext = (context && context.extension) || {};
  const repo = ext.repository || ext.repo || {};
  const pr = ext.pullRequest || ext.pullrequest || {};
  const workspace = ext.workspace || {};
  // PR-action context has no workspace field; `location` URL carries the slug.
  const locationSlug = workspaceSlugFromLocation(ext.location || workspace.location);
  const rawPrId =
    pr.id != null
      ? Number(pr.id)
      : ext.prId != null
        ? Number(ext.prId)
        : ext.pullRequestId != null
          ? Number(ext.pullRequestId)
          : null;
  return {
    workspaceUuid:
      ext.workspaceUuid || workspace.uuid || workspace.id || locationSlug || null,
    repoUuid: repo.uuid || repo.id || ext.repoUuid || ext.repositoryUuid || null,
    // Positive-integer only (backend normalises too): never render "#NaN"
    // or send 1.5/-1 upstream.
    prId: rawPrId != null && Number.isInteger(rawPrId) && rawPrId > 0 ? rawPrId : null,
  };
}

const App = () => {
  const context = useProductContext();
  const payload = contextPayload(context);
  const prLabel = payload.prId != null ? `#${payload.prId}` : '?';

  const [status, setStatus] = useState('idle'); // idle | running | done | error | rovo
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [runningKind, setRunningKind] = useState('primary'); // primary | forge (button label while running)
  const [policyInfo, setPolicyInfo] = useState(null);
  const [policyBusy, setPolicyBusy] = useState(false);
  // Visible failure line for policy changes — setPolicyMode errors (e.g. the
  // admin-only permission check) must never be silently swallowed.
  const [policyMsg, setPolicyMsg] = useState('');
  // Synchronous submit lock: `status` state lags a rapid double-click.
  const busyRef = useRef(false);

  // Pre-run policy preview (best-effort; modal stays usable on failure).
  // Product context arrives asynchronously after first render, so re-run
  // when the identifiers land instead of firing once with an empty payload
  // (which previewed as "Missing PR context").
  const { workspaceUuid, repoUuid, prId } = payload;
  useEffect(() => {
    if (!prId || !repoUuid) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const info = await invoke('getPolicyInfo', { workspaceUuid, repoUuid, prId });
        if (!cancelled && info) setPolicyInfo(info);
      } catch (e) {
        if (!cancelled) setPolicyInfo({ applicable: false, mode: 'unknown', message: 'Policy preview unavailable.' });
      }
    })();
    return () => { cancelled = true; };
  }, [workspaceUuid, repoUuid, prId]);

  // One-line preview: Builder (family) → Reviewer (family) · MODE (plain-words).
  // Falls back to the short backend message (exempt/off/warn cases).
  const policyMode = String((policyInfo && policyInfo.mode) || 'block').toLowerCase();
  const policyModeWords = policyMode === 'warn'
    ? 'WARN (merges allowed)'
    : policyMode === 'off'
      ? 'OFF (gate disabled)'
      : policyMode === 'unknown'
        ? ''
        : 'BLOCK (merge blocked)';
  const builderLine = policyInfo && policyInfo.suggestedReviewer && policyInfo.builder
    ? `Builder: ${policyInfo.builder} (${policyInfo.builderFamily}) → Reviewer (first choice): ${policyInfo.suggestedReviewer.model} (${policyInfo.suggestedReviewer.family}) · ${policyModeWords}`
    : (policyInfo ? (policyInfo.message || '') : '');
  // Plain-language policy line above the toggle buttons: what the mode
  // actually does to merges, not just its enum name.
  const policyLine = policyMode === 'unknown'
    ? 'Policy preview unavailable. Change:'
    : policyMode === 'warn'
    ? 'Policy: WARN — merges allowed, review is advisory only. Change:'
    : policyMode === 'off'
      ? 'Policy: OFF — gate disabled, merges are never blocked by ReviewRelay. Change:'
      : 'Policy: BLOCK — merges blocked until a different-family APPROVE exists. Change:';

  const runReview = async () => {
    if (busyRef.current) return; // synchronous double-submit guard
    busyRef.current = true;
    setRunningKind('primary');
    setStatus('running');
    setError('');
    try {
      const res = await invoke('runReview', payload);
      if (!res || !res.success) {
        setStatus('error');
        setError((res && res.error) || 'Review failed (no error detail).');
        return;
      }
      setResult(res);
      setStatus('done');
    } catch (e) {
      setStatus('error');
      setError(e && e.message ? e.message : String(e));
    } finally {
      busyRef.current = false;
    }
  };

  // Rovo compare is a pure help panel: Rovo Code Reviewer has no API to
  // invoke or read (verified), so there is nothing to call — show the steps
  // and the model-opacity note directly. No PR comment is posted.
  const showRovoInfo = () => {
    if (busyRef.current) return;
    setResult(null);
    setError('');
    setStatus('rovo');
  };

  // Separate Forge LLM pass: own button, own resolver call,
  // own done state. Always force=true — the per-head attempt cap (3) in
  // core bounds repeat clicks and billed calls.
  const runForgeOnly = async () => {
    if (busyRef.current) return; // synchronous double-submit guard
    busyRef.current = true;
    setRunningKind('forge');
    setStatus('running');
    setError('');
    try {
      const res = await invoke('runForgeOnly', { ...payload, force: true });
      if (!res || !res.success) {
        setStatus('error');
        setError((res && res.error) || 'Forge review failed (no error detail).');
        return;
      }
      setResult(res);
      setStatus('forgeDone');
    } catch (e) {
      setStatus('error');
      setError(e && e.message ? e.message : String(e));
    } finally {
      busyRef.current = false;
    }
  };

  // In-modal policy toggle (block/warn/off) via the resolver — replaces the
  // token webtrigger for everyday use. Buttons live OUTSIDE <Form> like the
  // Rovo button (inside-Form async onClick previously crashed the reconciler).
  const setPolicy = async (mode) => {
    if (policyBusy || busyRef.current) return;
    busyRef.current = true;
    setPolicyBusy(true);
    try {
      const res = await invoke('setPolicyMode', { workspaceUuid, repoUuid, prId, mode });
      if (res && res.success) {
        setPolicyMsg('');
        const info = await invoke('getPolicyInfo', { workspaceUuid, repoUuid, prId });
        // Refresh the preview only on a real preview response: an
        // error-shaped fallback must not wipe the builder/reviewer line.
        const previewFailed = info && String(info.message || '').startsWith('Policy preview unavailable');
        if (info && !previewFailed) setPolicyInfo(info);
      } else {
        setPolicyMsg(`Policy update failed: ${(res && res.error) || 'unknown error'}`);
        setPolicyInfo((prev) => (prev ? { ...prev, message: `Policy update failed: ${(res && res.error) || 'unknown error'}` } : prev));
      }
    } catch (e) {
      setPolicyMsg(`Policy update failed: ${e && e.message ? e.message : String(e)}`);
      setPolicyInfo((prev) => (prev ? { ...prev, message: `Policy update failed: ${e && e.message ? e.message : String(e)}` } : prev));
    } finally {
      busyRef.current = false;
      setPolicyBusy(false);
    }
  };

  // Return from a done/rovo panel to the action form so the other buttons
  // (e.g. Forge-only after a primary run) stay reachable without reopening.
  const backToOptions = () => {
    setResult(null);
    setError('');
    setStatus('idle');
  };

  // Close reliability: bare-content action surfaces have no app-owned chrome,
  // so dismiss is host-owned. Try bridge close first (fire-and-forget, sync
  // handler — async onClick returns previously crashed the reconciler);
  // ESC/backdrop remain the guaranteed host paths, stated in copy everywhere.
  const close = () => {
    try {
      const p = view.close();
      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          try { console.log('[ReviewRelay] view.close() rejected — use ESC to dismiss.'); } catch {}
        });
      }
    } catch (e) {
      try { console.log('[ReviewRelay] view.close() unavailable — use ESC to dismiss.'); } catch {}
    }
  };

  // Deliberately NO nested <Modal>: for bitbucket:repoPullRequestAction the
  // host mounts this component inside its own modal surface on menu click
  // ("the module's function renders a modal dialog"). Rendering our own
  // Modal inside it risks a blank/double-modal surface, so first paint is
  // plain content the host can display unconditionally.
  // Minimal supported tree only (no Stack/Box/FormFooter/<strong> — each
  // removed suspect narrows the "Refresh app" render crash by bisection).
  let body;
  if (status === 'done' && result) {
    body = (
      <>
        <Text>{`Verdict: ${result.verdict || '—'}`}</Text>
        <Text>{`${result.builder || '—'} (${result.builderFamily || '—'}) → ${result.reviewerModel || '—'} (${result.reviewerFamily || '—'})`}</Text>
        <Text>
          {result.attemptLimitReached
            ? 'Attempt limit for this head reached — returning the stored verdict (no new review). Push a fix to re-review.'
            : result.cached
              ? 'Already reviewed at this head — no new comment posted.'
              : 'Findings posted as a PR comment.'}
        </Text>
        <Button appearance="default" onClick={backToOptions}>
          Back to options
        </Button>
        <Button appearance="default" onClick={close}>
          Close (or press ESC)
        </Button>
      </>
    );
  } else if (status === 'forgeDone' && result) {
    body = (
      <>
        <Text>{`Forge LLM verdict: ${result.verdict || '—'} (gates merge for non-Claude builders)`}</Text>
        <Text>{`${result.builder || '—'} (${result.builderFamily || '—'}) → ${result.reviewerModel || '—'} (${result.reviewerFamily || '—'})`}</Text>
        <Text>
          {result.attemptLimitReached
            ? 'Attempt limit for this head reached — returning the stored Forge verdict.'
            : result.placeholder
              ? 'Forge LLM placeholder review — API disabled, no model call was made.'
              : result.skipped
                ? `Skipped: ${result.reason || 'same-family catalog'}`
                : result.cached
                  ? 'Already reviewed by Forge at this head — no new comment posted.'
                  : 'Forge findings posted as a separate PR comment.'}
        </Text>
        <Button appearance="default" onClick={backToOptions}>
          Back to options
        </Button>
        <Button appearance="default" onClick={close}>
          Close (or press ESC)
        </Button>
      </>
    );
  } else if (status === 'rovo') {
    body = (
      <>
        <Text size="large" weight="bold">How to compare with Rovo</Text>
        <Text>Rovo does not disclose the exact model family used for its reviews — ReviewRelay bridges that gap: it declares the builder’s model family, selects a reviewer from a different family, and records both in the verdict.</Text>
        <Text>ReviewRelay cannot invoke Rovo Code Reviewer, so the comparison is manual:</Text>
        <Text>1. Enable it first (Jira admin): Rovo Dev → Settings → Bitbucket repositories. Requires a paid Jira/Teamwork plan; reviews use Rovo credits.</Text>
        <Text>No admin or plan? Then the Code Reviewer panel doesn’t exist on your install and the comparison ends here — the ReviewRelay verdict stands on its own.</Text>
        <Text>2. Open the Code Reviewer panel on this PR.</Text>
        <Text>3. Click “Review code” (PR author only).</Text>
        <Text>4. Compare its findings with the ReviewRelay verdict.</Text>
        <Button appearance="default" onClick={backToOptions}>
          Back to options
        </Button>
        <Button appearance="default" onClick={close}>
          Close (or press ESC)
        </Button>
      </>
    );
  } else if (status === 'error') {
    body = (
      <>
        <Text>{`Error: ${error}`}</Text>
        <Text>Press ESC to close, or try again.</Text>
        <Button appearance="primary" onClick={() => { setStatus('idle'); setError(''); }}>
          Try again
        </Button>
        <Button appearance="default" onClick={close}>
          Close window
        </Button>
      </>
    );
  } else {
    // Secondary (Rovo) button OUTSIDE <Form> on purpose (inside-Form async
    // onClick previously crashed the reconciler: "Error rendering app").
    body = (
      <>
        <Form onSubmit={runReview}>
          <Text size="large" weight="bold">{`Cross-family review for pull request ${prLabel}`}</Text>
          {policyInfo ? (
            <Text>{builderLine}</Text>
          ) : (
            <Text>Loading…</Text>
          )}
          <Text>{''}</Text>
          <Text>{''}</Text>
          <Button type="submit" appearance="primary">
            {status === 'running' && runningKind === 'primary' ? 'Running review…' : 'Run cross-family review'}
          </Button>
        </Form>
        <Text>{''}</Text>
        <Text>{''}</Text>
        <Button appearance="primary" onClick={runForgeOnly}>
          {status === 'running' && runningKind === 'forge' ? 'Running Forge review…' : 'Run Forge LLM review'}
        </Button>
        <Text>{''}</Text>
        <Text>{`${policyLine}${policyBusy ? ' (updating…)' : ''}`}</Text>
        <Button appearance="default" onClick={() => setPolicy('block')}>Block merges</Button>
        <Button appearance="default" onClick={() => setPolicy('warn')}>Warn only</Button>
        <Button appearance="default" onClick={() => setPolicy('off')}>Off</Button>
        {policyMsg ? <Text>{policyMsg}</Text> : null}
        <Text>{''}</Text>
        <Button appearance="default" onClick={showRovoInfo}>
          How to compare with Rovo
        </Button>
      </>
    );
  }

  return <>{body}</>;
};

// UI Kit latest (render: native) requires the bundle to explicitly render the
// component tree over the bridge — a bare default export is ignored by the
// host, which is why the modal previously painted blank with zero invokes.
ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

export default App;
