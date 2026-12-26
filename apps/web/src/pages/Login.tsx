import React, { useState, useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import {
  PhoneCall,
  AlertCircle,
  ShieldCheck,
  ArrowLeft,
  RefreshCw,
  KeyRound,
  Mail,
  MessageSquare,
  Lock,
  Clock,
  CheckCircle2,
  Building2,
  XCircle
} from 'lucide-react';
import { AuthCapabilities, OrgJoinRequest, OtpChannel } from '@teletrack/shared-types';

type LoginMode = 'password' | 'email_otp' | 'whatsapp';
type OnboardingStep = null | 'NEEDS_ORG_ID' | 'PENDING_APPROVAL' | 'REJECTED';

export const Login: React.FC = () => {
  const {
    login,
    sendWhatsAppLoginOtp,
    submitWhatsAppOrg,
    checkWhatsAppApproval,
    sendEmailLoginOtp,
    verifyLoginOtp,
    resendLoginOtp,
    client
  } = useAuth();
  const navigate = useNavigate();

  const [capabilities, setCapabilities] = useState<AuthCapabilities | null>(null);
  const [loginMode, setLoginMode] = useState<LoginMode>('password');

  const [orgCode, setOrgCode] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [phone, setPhone] = useState('');
  const [preferredPhoneChannel, setPreferredPhoneChannel] = useState<'whatsapp' | 'sms'>('whatsapp');

  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // Step 2: OTP / 2FA verification state
  const [mfaChallengeToken, setMfaChallengeToken] = useState<string | null>(null);
  const [otpChannel, setOtpChannel] = useState<OtpChannel>('whatsapp');
  const [maskedDestination, setMaskedDestination] = useState<string>('');
  const [otpCode, setOtpCode] = useState('');
  const [resending, setResending] = useState(false);

  // Step 3: Post-WhatsApp Org ID & Admin Authorization state
  const [onboardingStep, setOnboardingStep] = useState<OnboardingStep>(null);
  const [onboardingToken, setOnboardingToken] = useState<string | null>(null);
  const [verifiedPhoneLabel, setVerifiedPhoneLabel] = useState('');
  const [joinFullName, setJoinFullName] = useState('');
  const [joinEmail, setJoinEmail] = useState('');
  const [pendingRequest, setPendingRequest] = useState<OrgJoinRequest | null>(null);
  const [checkingApproval, setCheckingApproval] = useState(false);

  useEffect(() => {
    client
      .getAuthConfig()
      .then(cfg => {
        setCapabilities(cfg);
        if (cfg.defaultOtpChannel === 'sms') {
          setPreferredPhoneChannel('sms');
        }
      })
      .catch(() => {
        // non-fatal
      });
  }, [client]);

  const resetAllFlows = () => {
    setMfaChallengeToken(null);
    setOtpCode('');
    setOnboardingStep(null);
    setOnboardingToken(null);
    setPendingRequest(null);
    setError(null);
    setInfo(null);
  };

  const enterOtpStep = (res: {
    challengeToken?: string;
    channel?: OtpChannel;
    maskedDestination?: string;
    maskedPhone?: string;
  }) => {
    const ch: OtpChannel = res.channel || 'whatsapp';
    setMfaChallengeToken(res.challengeToken || null);
    setOtpChannel(ch);
    setMaskedDestination(res.maskedDestination || res.maskedPhone || 'your registered contact');
    setOtpCode('');
    setInfo(
      ch === 'email'
        ? 'Enter the 6-digit login code sent to your email inbox.'
        : ch === 'whatsapp'
        ? 'Enter the 6-digit verification code sent to your WhatsApp via Twilio.'
        : 'Enter the 6-digit SMS verification code sent via Twilio.'
    );
  };

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setLoading(true);
    try {
      const result = await login(
        email.trim(),
        password,
        orgCode.trim() || undefined,
        preferredPhoneChannel
      );
      if (result.mfaRequired && result.challengeToken) {
        enterOtpStep(result);
      } else {
        navigate('/');
      }
    } catch (err: any) {
      setError(err.message || 'Login failed');
    } finally {
      setLoading(false);
    }
  };

  const handleEmailOtpSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setLoading(true);
    try {
      const result = await sendEmailLoginOtp(email.trim(), orgCode.trim() || undefined);
      if (result.challengeToken) {
        enterOtpStep(result);
      }
    } catch (err: any) {
      setError(err.message || 'Failed to send email login code');
    } finally {
      setLoading(false);
    }
  };

  const handleWhatsAppSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setLoading(true);
    try {
      // Step 1 asks ONLY for phone; Org ID is requested right after WhatsApp auth
      const result = await sendWhatsAppLoginOtp(phone.trim(), undefined, preferredPhoneChannel);
      if (result.challengeToken) {
        enterOtpStep(result);
      }
    } catch (err: any) {
      setError(err.message || 'Failed to send WhatsApp verification code');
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
      const res = await verifyLoginOtp(mfaChallengeToken, otpCode.trim());
      if (res.onboardingRequired && res.onboardingToken) {
        setMfaChallengeToken(null);
        setOtpCode('');
        setOnboardingToken(res.onboardingToken);
        setVerifiedPhoneLabel(res.maskedPhone || res.phone || maskedDestination);
        if (res.user?.fullName) setJoinFullName(res.user.fullName);
        if (res.user?.email && !res.user.email.endsWith('.local')) setJoinEmail(res.user.email);
        if (res.pendingRequest) setPendingRequest(res.pendingRequest);
        setOnboardingStep(res.onboardingStatus || 'NEEDS_ORG_ID');
        setInfo(
          res.onboardingStatus === 'PENDING_APPROVAL'
            ? 'Your WhatsApp number is verified and awaiting approval from your Organization Admin.'
            : 'WhatsApp verified! Enter your Organization ID to sign in or request access.'
        );
      } else {
        navigate('/');
      }
    } catch (err: any) {
      setError(err.message || 'Invalid verification code');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmitOrgId = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onboardingToken) return;
    setError(null);
    setInfo(null);
    setLoading(true);
    try {
      const res = await submitWhatsAppOrg({
        onboardingToken,
        orgCode: orgCode.trim(),
        fullName: joinFullName.trim() || undefined,
        email: joinEmail.trim() || undefined
      });
      if (!res.onboardingRequired && res.token) {
        navigate('/');
        return;
      }
      if (res.pendingRequest) setPendingRequest(res.pendingRequest);
      setOnboardingStep(res.onboardingStatus || 'PENDING_APPROVAL');
      setInfo('Access request submitted! An Organization Admin will review and assign your role.');
    } catch (err: any) {
      setError(err.message || 'Failed to verify Organization ID');
    } finally {
      setLoading(false);
    }
  };

  const handleCheckApproval = async () => {
    if (!onboardingToken) return;
    setError(null);
    setInfo(null);
    setCheckingApproval(true);
    try {
      const res = await checkWhatsAppApproval(onboardingToken);
      if (!res.onboardingRequired && res.token) {
        navigate('/');
        return;
      }
      if (res.pendingRequest) setPendingRequest(res.pendingRequest);
      setOnboardingStep(res.onboardingStatus || 'PENDING_APPROVAL');
      if (res.onboardingStatus === 'PENDING_APPROVAL') {
        setInfo('Still awaiting authorization from your Organization Admin. Please check again shortly.');
      } else if (res.onboardingStatus === 'REJECTED') {
        setError(
          res.pendingRequest?.rejectionReason ||
            'Your access request was declined by the Organization Admin.'
        );
      }
    } catch (err: any) {
      setError(err.message || 'Failed to check approval status');
    } finally {
      setCheckingApproval(false);
    }
  };

  const handleResendOtp = async (overrideChannel?: OtpChannel) => {
    if (!mfaChallengeToken) return;
    setError(null);
    setInfo(null);
    setResending(true);
    try {
      const target = overrideChannel || otpChannel;
      const res = await resendLoginOtp(mfaChallengeToken, target);
      setMfaChallengeToken(res.challengeToken);
      setOtpChannel(res.channel || target);
      setMaskedDestination(res.maskedDestination || res.maskedPhone || maskedDestination);
      setInfo(
        (res.channel || target) === 'email'
          ? 'A fresh login code has been sent to your email.'
          : (res.channel || target) === 'whatsapp'
          ? 'A fresh verification code has been sent to your WhatsApp.'
          : 'A fresh verification code has been sent via SMS.'
      );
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

  const channelLabel =
    otpChannel === 'whatsapp'
      ? 'WhatsApp Verification (Twilio)'
      : otpChannel === 'email'
      ? 'Email Login Verification'
      : 'SMS Verification (Twilio)';

  const inSecondaryStep = Boolean(mfaChallengeToken || onboardingStep);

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
          {/* Login Mode Tabs */}
          {!inSecondaryStep && (
            <div className="grid grid-cols-3 gap-1.5 p-1 bg-slate-100 rounded-xl mb-5 text-xs font-semibold">
              <button
                type="button"
                onClick={() => {
                  setLoginMode('password');
                  setError(null);
                  setInfo(null);
                }}
                className={`flex items-center justify-center gap-1 py-2 px-2 rounded-lg transition ${
                  loginMode === 'password'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                <Lock className="h-3.5 w-3.5" />
                <span>Password</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setLoginMode('email_otp');
                  setError(null);
                  setInfo(null);
                }}
                className={`flex items-center justify-center gap-1 py-2 px-2 rounded-lg transition ${
                  loginMode === 'email_otp'
                    ? 'bg-white text-blue-700 shadow-sm'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                <Mail className="h-3.5 w-3.5" />
                <span>Email OTP</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setLoginMode('whatsapp');
                  setError(null);
                  setInfo(null);
                }}
                className={`flex items-center justify-center gap-1 py-2 px-2 rounded-lg transition ${
                  loginMode === 'whatsapp'
                    ? 'bg-white text-emerald-700 shadow-sm'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                <MessageSquare className="h-3.5 w-3.5" />
                <span>WhatsApp</span>
              </button>
            </div>
          )}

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

          {/* STEP 3A: Post-WhatsApp Auth -> Enter Organization ID */}
          {onboardingStep === 'NEEDS_ORG_ID' ? (
            <form className="space-y-4" onSubmit={handleSubmitOrgId}>
              <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center gap-2 text-xs text-emerald-800">
                <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                <span>
                  WhatsApp Verified: <strong className="font-mono">{verifiedPhoneLabel}</strong>
                </span>
              </div>

              <div className="text-center space-y-1">
                <div className="inline-flex items-center justify-center h-10 w-10 rounded-full bg-indigo-50 text-indigo-600">
                  <Building2 className="h-5 w-5" />
                </div>
                <h3 className="text-lg font-bold text-slate-900">Enter Your Organization ID</h3>
                <p className="text-xs text-slate-500">
                  Approved members sign in immediately. New users will be routed to the Organization Admin for authorization & role assignment.
                </p>
              </div>

              <div>
                <label
                  htmlFor="join-org-code"
                  className="block text-xs font-semibold uppercase tracking-wider text-slate-700"
                >
                  Organization ID (Org ID) *
                </label>
                <div className="relative mt-1">
                  <KeyRound className="h-4 w-4 text-slate-400 absolute left-3 top-3" />
                  <input
                    id="join-org-code"
                    type="text"
                    required
                    value={orgCode}
                    onChange={e => setOrgCode(e.target.value.toUpperCase())}
                    placeholder="e.g. ORG-ACME-3333"
                    className="block w-full rounded-lg border border-slate-300 pl-9 pr-3.5 py-2.5 text-sm font-mono font-semibold text-slate-900 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="join-full-name"
                  className="block text-xs font-semibold uppercase tracking-wider text-slate-700"
                >
                  Your Full Name <span className="text-slate-400 font-normal normal-case">(Required if requesting new access)</span>
                </label>
                <input
                  id="join-full-name"
                  type="text"
                  value={joinFullName}
                  onChange={e => setJoinFullName(e.target.value)}
                  placeholder="e.g. Rohan Verma"
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                />
              </div>

              <div>
                <label
                  htmlFor="join-email"
                  className="block text-xs font-semibold uppercase tracking-wider text-slate-700"
                >
                  Work Email <span className="text-slate-400 font-normal normal-case">(Optional)</span>
                </label>
                <input
                  id="join-email"
                  type="email"
                  value={joinEmail}
                  onChange={e => setJoinEmail(e.target.value)}
                  placeholder="rohan@company.com"
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                />
              </div>

              <button
                type="submit"
                disabled={loading || !orgCode.trim()}
                className="w-full flex justify-center py-2.5 px-4 rounded-lg shadow-sm text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 transition"
              >
                {loading ? 'Submitting...' : 'Continue with Organization ID'}
              </button>

              <button
                type="button"
                onClick={resetAllFlows}
                className="w-full flex items-center justify-center gap-1 text-xs text-slate-500 hover:text-slate-800 font-medium pt-1"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Start Over</span>
              </button>
            </form>
          ) : onboardingStep === 'PENDING_APPROVAL' || onboardingStep === 'REJECTED' ? (
            /* STEP 3B: Awaiting Organization Admin Approval & Role Assignment */
            <div className="space-y-5 text-center">
              <div
                className={`inline-flex items-center justify-center h-12 w-12 rounded-full mx-auto ${
                  onboardingStep === 'REJECTED'
                    ? 'bg-rose-50 text-rose-600'
                    : 'bg-amber-50 text-amber-600'
                }`}
              >
                {onboardingStep === 'REJECTED' ? (
                  <XCircle className="h-7 w-7" />
                ) : (
                  <Clock className="h-7 w-7" />
                )}
              </div>

              <div>
                <h3 className="text-lg font-bold text-slate-900">
                  {onboardingStep === 'REJECTED'
                    ? 'Access Request Declined'
                    : 'Awaiting Organization Admin Approval'}
                </h3>
                <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                  {onboardingStep === 'REJECTED'
                    ? 'The organization administrator declined this request. Contact your administrator for assistance.'
                    : 'Your WhatsApp number is verified. An Owner or Admin of your organization must authorize your access and assign your role (Executive, Manager, or Admin).'}
                </p>
              </div>

              {pendingRequest && (
                <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-left text-xs space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400 font-semibold uppercase">Organization</span>
                    <span className="font-bold text-slate-900">
                      {pendingRequest.organizationName || pendingRequest.orgCode}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400 font-semibold uppercase">Org ID</span>
                    <span className="font-mono font-bold text-indigo-700">{pendingRequest.orgCode}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400 font-semibold uppercase">Verified Mobile</span>
                    <span className="font-mono text-slate-700">{verifiedPhoneLabel || pendingRequest.phone}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400 font-semibold uppercase">Status</span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${
                        onboardingStep === 'REJECTED'
                          ? 'bg-rose-100 text-rose-700'
                          : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      {pendingRequest.status}
                    </span>
                  </div>
                </div>
              )}

              {onboardingStep === 'PENDING_APPROVAL' ? (
                <button
                  type="button"
                  disabled={checkingApproval}
                  onClick={handleCheckApproval}
                  className="w-full flex justify-center items-center gap-2 py-2.5 px-4 rounded-lg shadow-sm text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 transition"
                >
                  <RefreshCw className={`h-4 w-4 ${checkingApproval ? 'animate-spin' : ''}`} />
                  <span>{checkingApproval ? 'Checking Status...' : 'Check Approval Status'}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setOnboardingStep('NEEDS_ORG_ID');
                    setError(null);
                    setInfo(null);
                  }}
                  className="w-full py-2.5 px-4 rounded-lg text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 transition"
                >
                  Try Another Organization ID
                </button>
              )}

              <button
                type="button"
                onClick={resetAllFlows}
                className="w-full flex items-center justify-center gap-1 text-xs text-slate-500 hover:text-slate-800 font-medium"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Back to Sign In</span>
              </button>
            </div>
          ) : mfaChallengeToken ? (
            /* STEP 2: OTP Verification (WhatsApp, Email OTP, or SMS) */
            <form className="space-y-5" onSubmit={handleVerifyOtp}>
              <div className="text-center space-y-1">
                <div
                  className={`inline-flex items-center justify-center h-11 w-11 rounded-full mb-1 ${
                    otpChannel === 'whatsapp'
                      ? 'bg-emerald-50 text-emerald-600'
                      : otpChannel === 'email'
                      ? 'bg-blue-50 text-blue-600'
                      : 'bg-indigo-50 text-indigo-600'
                  }`}
                >
                  {otpChannel === 'whatsapp' ? (
                    <MessageSquare className="h-6 w-6" />
                  ) : otpChannel === 'email' ? (
                    <Mail className="h-6 w-6" />
                  ) : (
                    <ShieldCheck className="h-6 w-6" />
                  )}
                </div>
                <h3 className="text-lg font-bold text-slate-900">{channelLabel}</h3>
                <p className="text-xs text-slate-500">
                  Enter the verification code sent to{' '}
                  <strong className="font-mono text-slate-700">{maskedDestination}</strong>
                </p>
              </div>

              <div>
                <label
                  htmlFor="login-otp"
                  className="block text-xs font-semibold uppercase tracking-wider text-slate-700"
                >
                  6-Digit Verification Code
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
                {loading ? 'Verifying Code...' : 'Verify Code'}
              </button>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 text-xs">
                <button
                  type="button"
                  onClick={resetAllFlows}
                  className="inline-flex items-center gap-1 text-slate-500 hover:text-slate-800 font-medium"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span>Back</span>
                </button>
                <div className="flex items-center gap-3">
                  {otpChannel === 'whatsapp' && capabilities?.twilioSmsEnabled && (
                    <button
                      type="button"
                      disabled={resending}
                      onClick={() => handleResendOtp('sms')}
                      className="text-indigo-600 hover:text-indigo-800 font-semibold disabled:opacity-50"
                    >
                      Send via SMS instead
                    </button>
                  )}
                  {otpChannel === 'sms' && capabilities?.twilioWhatsappEnabled && (
                    <button
                      type="button"
                      disabled={resending}
                      onClick={() => handleResendOtp('whatsapp')}
                      className="text-emerald-600 hover:text-emerald-800 font-semibold disabled:opacity-50"
                    >
                      Send via WhatsApp
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={resending}
                    onClick={() => handleResendOtp()}
                    className="inline-flex items-center gap-1 text-blue-600 hover:text-blue-800 font-semibold disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${resending ? 'animate-spin' : ''}`} />
                    <span>{resending ? 'Sending...' : 'Resend'}</span>
                  </button>
                </div>
              </div>
            </form>
          ) : loginMode === 'password' ? (
            <form className="space-y-4" onSubmit={handlePasswordSubmit}>
              <div>
                <label
                  htmlFor="login-org-code"
                  className="block text-xs font-semibold uppercase tracking-wider text-slate-700"
                >
                  Organization ID <span className="text-slate-400 font-normal normal-case">(Optional)</span>
                </label>
                <div className="relative mt-1">
                  <KeyRound className="h-4 w-4 text-slate-400 absolute left-3 top-3" />
                  <input
                    id="login-org-code"
                    type="text"
                    value={orgCode}
                    onChange={e => setOrgCode(e.target.value.toUpperCase())}
                    placeholder="e.g. ORG-ACME-3333"
                    className="block w-full rounded-lg border border-slate-300 pl-9 pr-3.5 py-2.5 text-sm font-mono text-slate-900 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="login-email"
                  className="block text-xs font-semibold uppercase tracking-wider text-slate-700"
                >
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
                <label
                  htmlFor="login-password"
                  className="block text-xs font-semibold uppercase tracking-wider text-slate-700"
                >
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
          ) : loginMode === 'email_otp' ? (
            <form className="space-y-4" onSubmit={handleEmailOtpSubmit}>
              <div className="p-3 rounded-xl bg-blue-50/70 border border-blue-100 text-xs text-slate-700">
                Sign in without a password using a 6-digit verification code emailed to your registered work address.
              </div>

              <div>
                <label
                  htmlFor="email-otp-org"
                  className="block text-xs font-semibold uppercase tracking-wider text-slate-700"
                >
                  Organization ID <span className="text-slate-400 font-normal normal-case">(Optional)</span>
                </label>
                <div className="relative mt-1">
                  <KeyRound className="h-4 w-4 text-slate-400 absolute left-3 top-3" />
                  <input
                    id="email-otp-org"
                    type="text"
                    value={orgCode}
                    onChange={e => setOrgCode(e.target.value.toUpperCase())}
                    placeholder="e.g. ORG-ACME-3333"
                    className="block w-full rounded-lg border border-slate-300 pl-9 pr-3.5 py-2.5 text-sm font-mono text-slate-900 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="email-otp-address"
                  className="block text-xs font-semibold uppercase tracking-wider text-slate-700"
                >
                  Registered Work Email
                </label>
                <input
                  id="email-otp-address"
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={e => setEmail(e.target.value)}
                  placeholder="name@company.com"
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                />
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full flex justify-center items-center gap-2 py-2.5 px-4 rounded-lg shadow-sm text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 transition"
              >
                <Mail className="h-4 w-4" />
                <span>{loading ? 'Sending Email Code...' : 'Send Email Login Code'}</span>
              </button>
            </form>
          ) : (
            <form className="space-y-4" onSubmit={handleWhatsAppSubmit}>
              <div className="p-3 rounded-xl bg-emerald-50/70 border border-emerald-200/70 text-xs text-emerald-900 leading-relaxed">
                Verify your mobile number via <strong>WhatsApp (Twilio)</strong>. Next, enter your <strong>Organization ID</strong> — approved members enter immediately, and new members wait for Admin role authorization.
              </div>

              <div>
                <label
                  htmlFor="wa-phone"
                  className="block text-xs font-semibold uppercase tracking-wider text-slate-700"
                >
                  Mobile Number (WhatsApp)
                </label>
                <input
                  id="wa-phone"
                  type="tel"
                  autoComplete="tel"
                  required
                  value={phone}
                  onChange={e => setPhone(e.target.value)}
                  placeholder="+919876543210"
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm font-mono text-slate-900 shadow-sm focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                />
                <p className="text-[11px] text-slate-400 mt-1">
                  One phone number can belong to only one organization.
                </p>
              </div>

              <div className="flex items-center gap-2 text-xs">
                <span className="text-slate-500 font-medium">Deliver via:</span>
                <button
                  type="button"
                  onClick={() => setPreferredPhoneChannel('whatsapp')}
                  className={`px-2.5 py-1 rounded-lg font-semibold border transition ${
                    preferredPhoneChannel === 'whatsapp'
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-300'
                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  WhatsApp
                </button>
                <button
                  type="button"
                  onClick={() => setPreferredPhoneChannel('sms')}
                  className={`px-2.5 py-1 rounded-lg font-semibold border transition ${
                    preferredPhoneChannel === 'sms'
                      ? 'bg-indigo-50 text-indigo-700 border-indigo-300'
                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  SMS
                </button>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full flex justify-center items-center gap-2 py-2.5 px-4 rounded-lg shadow-sm text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 transition"
              >
                <MessageSquare className="h-4 w-4" />
                <span>
                  {loading
                    ? 'Sending Code...'
                    : preferredPhoneChannel === 'whatsapp'
                    ? 'Send WhatsApp Login OTP'
                    : 'Send SMS Login OTP'}
                </span>
              </button>
            </form>
          )}

          {/* Quick Demo Fill Buttons (only enabled in development / explicit env flag) */}
          {showDemoAccounts && !inSecondaryStep && loginMode === 'password' && (
            <div className="mt-6 pt-6 border-t border-slate-100">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2.5 text-center">
                Dev Quick-Fill Accounts
              </p>
              <div className="grid grid-cols-2 gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => fillDemoAccount('owner@acme.com', 'ORG-ACME-3333')}
                  className="p-2 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 font-medium transition text-left"
                >
                  Acme Owner
                </button>
                <button
                  type="button"
                  onClick={() => fillDemoAccount('rahul@acme.com', 'ORG-ACME-3333')}
                  className="p-2 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 font-medium transition text-left"
                >
                  Executive (Rahul)
                </button>
                <button
                  type="button"
                  onClick={() => fillDemoAccount('owner@globalconnect.com', 'ORG-GLOB-3333')}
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
