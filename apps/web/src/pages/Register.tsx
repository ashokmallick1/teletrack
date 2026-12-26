import React, { useState, useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import {
  Building2,
  AlertCircle,
  CheckCircle2,
  ShieldCheck,
  Smartphone,
  Copy,
  Check,
  ArrowRight,
  Lock
} from 'lucide-react';
import { AuthCapabilities } from '@teletrack/shared-types';

export const Register: React.FC = () => {
  const { register, client } = useAuth();
  const navigate = useNavigate();

  const [capabilities, setCapabilities] = useState<AuthCapabilities | null>(null);
  const [step, setStep] = useState<'CHECK_EMAIL' | 'CREATE_ORG' | 'SUCCESS'>('CHECK_EMAIL');

  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');

  // Twilio WhatsApp / SMS OTP verification state
  const [otpRequired, setOtpRequired] = useState(false);
  const [otpChannel, setOtpChannel] = useState<'whatsapp' | 'sms'>('whatsapp');
  const [challengeId, setChallengeId] = useState<string | null>(null);
  const [maskedPhone, setMaskedPhone] = useState<string>('');
  const [otpCode, setOtpCode] = useState('');
  const [sendingOtp, setSendingOtp] = useState(false);

  // Success state with generated Org ID
  const [createdOrgCode, setCreatedOrgCode] = useState('');
  const [copiedCode, setCopiedCode] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    client
      .getAuthConfig()
      .then(cfg => {
        setCapabilities(cfg);
        setOtpRequired(cfg.twilioMfaEnabled);
      })
      .catch(() => {
        // non-fatal
      });
  }, [client]);

  const handleCheckEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await client.checkOrgEmail(email.trim());
      if (!res.authorized) {
        setError(
          res.message ||
            'This email is not pre-approved to create an organization. Contact the TeleTrack Super Admin.'
        );
        return;
      }
      if (res.organizationName) {
        setCompanyName(res.organizationName);
      }
      setOtpRequired(Boolean(res.otpRequired));
      setStep('CREATE_ORG');
    } catch (err: any) {
      setError(err.message || 'Failed to verify email authorization');
    } finally {
      setLoading(false);
    }
  };

  const handleSendOtp = async () => {
    setError(null);
    if (!phone.trim()) {
      setError('Enter your mobile phone number (e.g. +919876543210) to receive the Twilio OTP.');
      return;
    }
    setSendingOtp(true);
    try {
      const res = await client.sendSignupOtp(email.trim(), phone.trim(), otpChannel);
      setChallengeId(res.challengeId);
      setMaskedPhone(res.maskedPhone);
      if (res.channel) setOtpChannel(res.channel);
    } catch (err: any) {
      setError(err.message || 'Failed to send verification code');
    } finally {
      setSendingOtp(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (otpRequired && (!challengeId || !otpCode.trim())) {
      setError('Please send and enter the Twilio SMS verification code before continuing.');
      return;
    }
    setLoading(true);
    try {
      const res = await register({
        email: email.trim(),
        password,
        fullName: fullName.trim(),
        organizationName: companyName.trim(),
        phone: phone.trim() || undefined,
        challengeId: challengeId || undefined,
        otpCode: otpCode.trim() || undefined
      });
      setCreatedOrgCode(res.orgCode);
      setStep('SUCCESS');
    } catch (err: any) {
      setError(err.message || 'Registration failed');
    } finally {
      setLoading(false);
    }
  };

  const handleCopyOrgCode = () => {
    if (!createdOrgCode) return;
    navigator.clipboard.writeText(createdOrgCode);
    setCopiedCode(true);
    setTimeout(() => setCopiedCode(false), 2000);
  };

  return (
    <div className="min-h-screen bg-slate-900 flex flex-col justify-center py-12 sm:px-6 lg:px-8">
      <div className="sm:mx-auto sm:w-full sm:max-w-md text-center">
        <div className="h-12 w-12 rounded-xl bg-blue-600 flex items-center justify-center text-white mx-auto shadow-lg shadow-blue-500/30">
          <Building2 className="h-6 w-6" />
        </div>
        <h2 className="mt-4 text-3xl font-extrabold text-white tracking-tight">
          Activate Organization
        </h2>
        <p className="mt-2 text-sm text-slate-400">
          Pre-approved organization admin onboarding & Org ID creation
        </p>
      </div>

      <div className="mt-8 sm:mx-auto sm:w-full sm:max-w-md">
        <div className="bg-white py-8 px-6 shadow-xl rounded-2xl sm:px-10 border border-slate-100">
          {/* Security status pills */}
          {step !== 'SUCCESS' && (
            <div className="mb-5 flex flex-wrap gap-1.5 justify-center">
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-700">
                <Lock className="h-3 w-3 text-blue-600" />
                Pre-Approved Admin Only
              </span>
              {capabilities?.supabaseAuthEnabled && (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                  <ShieldCheck className="h-3 w-3" />
                  Supabase Auth
                </span>
              )}
              {otpRequired && (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                  <Smartphone className="h-3 w-3" />
                  Twilio WhatsApp / SMS 2FA
                </span>
              )}
            </div>
          )}

          {error && (
            <div className="mb-4 rounded-xl bg-rose-50 p-3.5 text-sm text-rose-700 flex items-center gap-2 border border-rose-200">
              <AlertCircle className="h-5 w-5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {step === 'CHECK_EMAIL' && (
            <form className="space-y-4" onSubmit={handleCheckEmail}>
              <div className="p-3.5 rounded-xl bg-blue-50/70 border border-blue-100 text-xs text-slate-700 leading-relaxed">
                Organization signup is restricted to pre-approved company admin emails. Once verified, you will become the <strong>Organization Owner</strong>, receive a unique <strong>Org ID</strong>, and be able to create Admin, Manager, and Executive accounts for your team.
              </div>

              <div>
                <label htmlFor="reg-email" className="block text-xs font-semibold uppercase tracking-wider text-slate-700">
                  Authorized Org Admin Email
                </label>
                <input
                  id="reg-email"
                  type="email"
                  required
                  value={email}
                  onChange={e => setEmail(e.target.value)}
                  placeholder="admin@yourcompany.com"
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                />
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full flex justify-center items-center gap-2 py-2.5 px-4 border border-transparent rounded-lg shadow-sm text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 transition"
              >
                <span>{loading ? 'Verifying Authorization...' : 'Verify Admin Email'}</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            </form>
          )}

          {step === 'CREATE_ORG' && (
            <form className="space-y-4" onSubmit={handleSubmit}>
              <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-between text-xs">
                <div className="flex items-center gap-2 text-emerald-800 min-w-0">
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                  <span className="font-semibold truncate">{email}</span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setStep('CHECK_EMAIL');
                    setChallengeId(null);
                    setOtpCode('');
                    setError(null);
                  }}
                  className="text-blue-600 hover:underline font-semibold ml-2 shrink-0"
                >
                  Change
                </button>
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700">
                  Organization / Company Name
                </label>
                <input
                  type="text"
                  required
                  value={companyName}
                  onChange={e => setCompanyName(e.target.value)}
                  placeholder="Acme Technologies Pvt Ltd"
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700">
                  Owner Full Name
                </label>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={e => setFullName(e.target.value)}
                  placeholder="Vikram Sharma"
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                />
              </div>

              <div>
                <div className="flex items-center justify-between">
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700">
                    Mobile Number (WhatsApp / SMS 2FA){otpRequired ? ' *' : ' (Recommended)'}
                  </label>
                  {otpRequired && (
                    <div className="flex gap-1 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setOtpChannel('whatsapp')}
                        className={`px-2 py-0.5 rounded font-semibold border ${
                          otpChannel === 'whatsapp'
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-300'
                            : 'bg-white text-slate-500 border-slate-200'
                        }`}
                      >
                        WhatsApp
                      </button>
                      <button
                        type="button"
                        onClick={() => setOtpChannel('sms')}
                        className={`px-2 py-0.5 rounded font-semibold border ${
                          otpChannel === 'sms'
                            ? 'bg-indigo-50 text-indigo-700 border-indigo-300'
                            : 'bg-white text-slate-500 border-slate-200'
                        }`}
                      >
                        SMS
                      </button>
                    </div>
                  )}
                </div>
                <div className="mt-1 flex gap-2">
                  <input
                    type="tel"
                    required={otpRequired}
                    value={phone}
                    onChange={e => setPhone(e.target.value)}
                    placeholder="+919876543210"
                    className="flex-1 rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm font-mono text-slate-900 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                  />
                  {otpRequired && (
                    <button
                      type="button"
                      disabled={sendingOtp || !phone.trim()}
                      onClick={handleSendOtp}
                      className={`px-3.5 py-2.5 rounded-lg text-white text-xs font-semibold disabled:opacity-50 transition shrink-0 ${
                        otpChannel === 'whatsapp'
                          ? 'bg-emerald-600 hover:bg-emerald-700'
                          : 'bg-indigo-600 hover:bg-indigo-700'
                      }`}
                    >
                      {sendingOtp ? 'Sending...' : challengeId ? 'Resend OTP' : otpChannel === 'whatsapp' ? 'Send WhatsApp' : 'Send SMS'}
                    </button>
                  )}
                </div>
              </div>

              {otpRequired && challengeId && (
                <div className="p-3.5 rounded-xl bg-emerald-50/70 border border-emerald-200 space-y-2">
                  <label className="block text-xs font-semibold uppercase tracking-wider text-emerald-900">
                    {otpChannel === 'whatsapp' ? 'WhatsApp' : 'SMS'} Verification Code (sent to {maskedPhone})
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    required
                    maxLength={10}
                    value={otpCode}
                    onChange={e => setOtpCode(e.target.value.replace(/\D/g, ''))}
                    placeholder="Enter 6-digit OTP"
                    className="block w-full rounded-lg border border-emerald-300 bg-white px-3.5 py-2.5 text-sm font-mono tracking-widest text-slate-900 focus:border-emerald-500 focus:outline-none"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700">
                  Password
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  placeholder="At least 8 characters"
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                />
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full flex justify-center py-2.5 px-4 border border-transparent rounded-lg shadow-sm text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 transition"
              >
                {loading ? 'Provisioning Organization...' : 'Create Organization & Generate Org ID'}
              </button>
            </form>
          )}

          {step === 'SUCCESS' && (
            <div className="text-center space-y-5">
              <div className="h-14 w-14 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center mx-auto">
                <CheckCircle2 className="h-8 w-8" />
              </div>
              <div>
                <h3 className="text-xl font-bold text-slate-900">Organization Activated!</h3>
                <p className="text-xs text-slate-500 mt-1">
                  Your account has been created as <strong>Organization Owner</strong>. Save your unique Organization ID below and share it with your team.
                </p>
              </div>

              <div className="p-4 rounded-2xl bg-indigo-50 border border-indigo-200 space-y-2">
                <p className="text-[11px] font-bold uppercase tracking-wider text-indigo-600">
                  Your Unique Organization ID (Org ID)
                </p>
                <div className="flex items-center justify-center gap-2">
                  <code className="font-mono text-2xl font-extrabold text-indigo-900 select-all">
                    {createdOrgCode}
                  </code>
                  <button
                    type="button"
                    onClick={handleCopyOrgCode}
                    className="p-2 rounded-lg bg-white border border-indigo-200 text-indigo-700 hover:bg-indigo-100 transition"
                    title="Copy Org ID"
                  >
                    {copiedCode ? <Check className="h-4 w-4 text-emerald-600" /> : <Copy className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <button
                type="button"
                onClick={() => navigate('/')}
                className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 shadow-sm transition"
              >
                <span>Open TeleTrack Dashboard</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          )}

          {step !== 'SUCCESS' && (
            <div className="mt-6 text-center text-sm text-slate-500">
              Already have an account?{' '}
              <Link to="/login" className="font-semibold text-blue-600 hover:text-blue-500">
                Sign in
              </Link>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
