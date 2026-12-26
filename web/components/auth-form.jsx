'use client';

import { useEffect, useState } from 'react';
import { ArrowRight, ShieldCheck } from 'lucide-react';
import { InlineError } from './ui.jsx';
import { api as defaultApi, errorText, setToken } from '@/lib/api';

/** Login and signup in his style. Signup takes an org name, or an invite code to join one. */
export default function AuthForm({ mode, api = defaultApi, onSignedIn }) {
  const signup = mode === 'signup';
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [orgName, setOrgName] = useState('');
  const [invite, setInvite] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!signup || typeof window === 'undefined') return;
    const q = new URLSearchParams(window.location.search);
    if (q.get('invite')) setInvite(q.get('invite'));
    if (q.get('email')) setEmail(q.get('email'));
  }, [signup]);
  async function submit(e) {
    e.preventDefault();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) { setError('Enter your email address.'); return; }
    if (password.length < 8) { setError('Passwords are at least 8 characters.'); return; }
    if (signup && !invite.trim() && !orgName.trim()) { setError('Name your company, or paste an invite code.'); return; }
    setBusy(true); setError('');
    try {
      const res = signup
        ? await api.signup({ email: email.trim(), password, org_name: orgName.trim() || 'Invited', ...(invite.trim() ? { invite_code: invite.trim() } : {}) })
        : await api.login({ email: email.trim(), password });
      setToken(res.token);
      if (onSignedIn) onSignedIn(res);
      else window.location.assign('/app/');
    } catch (err) {
      setError(errorText(err));
    } finally { setBusy(false); }
  }
  return (
    <div className="auth-shell">
      <form className="auth-card" onSubmit={submit} aria-label={signup ? 'Create your office' : 'Sign in'}>
        <div className="sidebar-brand auth-brand"><div className="brand-icon"><span>a</span><i /></div><span className="brand-word">agentroom</span><span className="brand-beta">HQ</span></div>
        <div className="overline"><span className="overline-mark">✳</span> {signup ? 'NEW WORKSPACE' : 'WELCOME BACK'}</div>
        <h1>{signup ? <>Open your <span>office.</span></> : <>Step back <span>inside.</span></>}</h1>
        <p className="auth-sub">{signup ? 'A 3D office for your AI employees: four floors, six desks each.' : 'Sign in to see your AI workforce at work.'}</p>
        {signup && !invite && <><label htmlFor="auth-org">Company name</label><input id="auth-org" value={orgName} onChange={(e) => setOrgName(e.target.value)} placeholder="e.g. Nova Labs" autoComplete="organization" /></>}
        <label htmlFor="auth-email">Email</label>
        <input id="auth-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@company.com" autoComplete="email" />
        <label htmlFor="auth-password">Password</label>
        <input id="auth-password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="At least 8 characters" autoComplete={signup ? 'new-password' : 'current-password'} />
        {signup && <><label htmlFor="auth-invite">Invite code (optional)</label><input id="auth-invite" value={invite} onChange={(e) => setInvite(e.target.value)} placeholder="Join a teammate’s workspace" /></>}
        {signup && invite && <p className="panel-note">You will join the workspace that invited you as a member.</p>}
        <InlineError text={error} />
        <button className="button primary-button modal-submit" type="submit" disabled={busy}>{busy ? 'One moment…' : signup ? 'Create my office' : 'Sign in'} <ArrowRight size={14} /></button>
        <a className="auth-switch" href={signup ? '/app/login/' : '/app/signup/'}>{signup ? 'Already have an office? Sign in' : 'New here? Create an office'}</a>
        <div className="modal-note"><ShieldCheck size={13} /> Runs on your own machine; nothing leaves it unless you add a cloud model</div>
      </form>
    </div>
  );
}
