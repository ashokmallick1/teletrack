import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { PhoneCall, AlertCircle, ShieldCheck, ArrowLeft, RefreshCw, KeyRound } from 'lucide-react';

export const Login: React.FC = () => {
  const { login, verifyLoginOtp, resendLoginOtp } = useAuth();
  const navigate = useNavigate();

  const [orgCode, setOrgCode] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // Step 2: Twilio SMS 2FA state
  const [mfaChallengeToken, setMfaChallengeToken] = useState<string | null>(null);
  const [maskedPhone, setMaskedPhone] = useState<string>('');
  const [otpCode, setOtpCode] = useState('');
  const [resending, setResending] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setLoading(true);
    try {
      const result = await login(email.trim(), password, orgCode.trim() || undefined);
      if (result.mfaRequired && result.challengeToken) {
        setMfaChallengeToken(result.challengeToken);
        setMaskedPhone(result.maskedPhone || 'your registered mobile');
        setOtpCode('');
        setInfo('Enter the 6-digit SMS verification code sent via Twilio.');
      } else {
        navigate('/');
      }
    } catch (err: any) {
      setError(err.message || 'Login failed');
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mfaChallengeToken) return;
    setError(null);
    setInfo(null);
    setLoading(true);
    try {
      await verifyLoginOtp(mfaChallengeToken, otpCode.trim());
      navigate('/');
    } catch (err: any) {
      setError(err.message || 'Invalid verification code');
    } finally {
      setLoading(false);
    }
  };

  const handleResendOtp = async () => {
    if (!mfaChallengeToken) return;
    setError(null);
    setInfo(null);
    setResending(true);
    try {
      const res = await resendLoginOtp(mfaChallengeToken);
      setMfaChallengeToken(res.challengeToken);
      setMaskedPhone(res.maskedPhone || maskedPhone);
      setInfo('A fresh verification code has been sent to your mobile.');
    } catch (err: any) {
      setError(err.message || 'Failed to resend code');
    } finally {
      setResending(false);
    }
  };

  const showDemoAccounts =
    import.meta.env.DEV || import.meta.env.VITE_ENABLE_DEMO_ACCOUNTS === 'true';

  const fillDemoAccount = (demoEmail: string, demoOrgCode = '') => {
    setEmail(demoEmail);
    setOrgCode(demoOrgCode);
    setPassword('');
  };

  return (
    <div className="min-h-screen bg-slate-900 flex flex-col justify-center py-12 sm:px-6 lg:px-8">
      <div className="sm:mx-auto sm:w-full sm:max-w-md text-center">
        <div className="h-12 w-12 rounded-xl bg-blue-600 flex items-center justify-center text-white mx-auto shadow-lg shadow-blue-500/30">
          <PhoneCall className="h-6 w-6" />
        </div>
        <h2 className="mt-4 text-3xl font-extrabold text-white tracking-tight">TeleTrack Cloud</h2>
        <p className="mt-2 text-sm text-slate-400">
          Enterprise SIM Call Analytics & Telecalling Intelligence
        </p>
      </div>

      <div className="mt-8 sm:mx-auto sm:w-full sm:max-w-md">
        <div className="bg-white py-8 px-6 shadow-xl rounded-2xl sm:px-10 border border-slate-100">
          {error && (
            <div className="mb-4 rounded-xl bg-rose-50 p-3.5 text-sm text-rose-700 flex items-center gap-2 border border-rose-200">
              <AlertCircle className="h-5 w-5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {info && (
            <div className="mb-4 rounded-xl bg-blue-50 p-3.5 text-sm text-blue-800 flex items-center gap-2 border border-blue-200">
              <ShieldCheck className="h-5 w-5 shrink-0 text-blue-600" />
              <span>{info}</span>
            </div>
          )}

          {mfaChallengeToken ? (
            <form className="space-y-5" onSubmit={handleVerifyOtp}>
              <div className="text-center space-y-1">
                <div className="inline-flex items-center justify-center h-11 w-11 rounded-full bg-indigo-50 text-indigo-600 mb-1">
                  <ShieldCheck className="h-6 w-6" />
                </div>
                <h3 className="text-lg font-bold text-slate-900">Twilio Two-Factor Verification</h3>
                <p className="text-xs text-slate-500">
                  Enter the SMS verification code sent to <strong className="font-mono text-slate-700">{maskedPhone}</strong>
                </p>
              </div>

              <div>
                <label htmlFor="login-otp" className="block text-xs font-semibold uppercase tracking-wider text-slate-700">
                  6-Digit SMS Code
                </label>
                <input
                  id="login-otp"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  required
                  maxLength={10}
                  value={otpCode}
                  onChange={e => setOtpCode(e.target.value.replace(/\D/g, ''))}
                  placeholder="123456"
                  className="mt-1 block w-full text-center font-mono text-xl tracking-[0.4em] rounded-lg border border-slate-300 px-3.5 py-3 text-slate-900 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                />
              </div>

              <button
                type="submit"
                disabled={loading || otpCode.length < 4}
                className="w-full flex justify-center py-2.5 px-4 border border-transparent rounded-lg shadow-sm text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 transition"
              >
                {loading ? 'Verifying Code...' : 'Verify & Sign In'}
              </button>

              <div className="flex items-center justify-between pt-2 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setMfaChallengeToken(null);
                    setOtpCode('');
                    setError(null);
                    setInfo(null);
                  }}
                  className="inline-flex items-center gap-1 text-slate-500 hover:text-slate-800 font-medium"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span>Back to Login</span>
                </button>
                <button
                  type="button"
                  disabled={resending}
                  onClick={handleResendOtp}
                  className="inline-flex items-center gap-1 text-blue-600 hover:text-blue-800 font-semibold disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${resending ? 'animate-spin' : ''}`} />
                  <span>{resending ? 'Sending...' : 'Resend Code'}</span>
                </button>
              </div>
            </form>
          ) : (
            <form className="space-y-4" onSubmit={handleSubmit}>
              <div>
                <label htmlFor="login-org-code" className="block text-xs font-semibold uppercase tracking-wider text-slate-700">
                  Organization ID <span className="text-slate-400 font-normal normal-case">(Optional)</span>
                </label>
                <div className="relative mt-1">
                  <KeyRound className="h-4 w-4 text-slate-400 absolute left-3 top-3" />
                  <input
                    id="login-org-code"
                    type="text"
                    value={orgCode}
                    onChange={e => setOrgCode(e.target.value.toUpperCase())}
                    placeholder="e.g. ORG-ACME-3301"
                    className="block w-full rounded-lg border border-slate-300 pl-9 pr-3.5 py-2.5 text-sm font-mono text-slate-900 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="login-email" className="block text-xs font-semibold uppercase tracking-wider text-slate-700">
                  Work Email or User ID
                </label>
                <input
                  id="login-email"
                  type="text"
                  autoComplete="username"
                  required
                  value={email}
                  onChange={e => setEmail(e.target.value)}
                  placeholder="name@company.com or username"
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                />
              </div>

              <div>
                <label htmlFor="login-password" className="block text-xs font-semibold uppercase tracking-wider text-slate-700">
                  Password
                </label>
                <input
                  id="login-password"
                  type="password"
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                />
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full flex justify-center py-2.5 px-4 border border-transparent rounded-lg shadow-sm text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 disabled:opacity-50 transition"
              >
                {loading ? 'Authenticating...' : 'Sign in to Dashboard'}
              </button>
            </form>
          )}

          {/* Quick Demo Fill Buttons (only enabled in development / explicit env flag) */}
          {showDemoAccounts && !mfaChallengeToken && (
            <div className="mt-6 pt-6 border-t border-slate-100">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2.5 text-center">
                Dev Quick-Fill Accounts
              </p>
              <div className="grid grid-cols-2 gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => fillDemoAccount('owner@acme.com', 'ORG-ACME-3301')}
                  className="p-2 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 font-medium transition text-left"
                >
                  Acme Owner
                </button>
                <button
                  type="button"
                  onClick={() => fillDemoAccount('rahul@acme.com', 'ORG-ACME-3301')}
                  className="p-2 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 font-medium transition text-left"
                >
                  Executive (Rahul)
                </button>
                <button
                  type="button"
                  onClick={() => fillDemoAccount('owner@globalconnect.com', 'ORG-GLOB-3302')}
                  className="p-2 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 font-medium transition text-left"
                >
                  Org B (Isolated)
                </button>
                <button
                  type="button"
                  onClick={() => fillDemoAccount('superadmin@teletrack.io', '')}
                  className="p-2 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 font-medium transition text-left"
                >
                  Super Admin
                </button>
              </div>
            </div>
          )}

          <div className="mt-6 text-center text-sm text-slate-500">
            Authorized org admin?{' '}
            <Link to="/register" className="font-semibold text-blue-600 hover:text-blue-500">
              Activate your Organization ID
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
};
