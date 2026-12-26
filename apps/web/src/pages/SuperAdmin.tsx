import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import {
  ShieldAlert,
  Building,
  Smartphone,
  PhoneCall,
  Users,
  ArrowRight,
  MailPlus,
  CheckCircle2,
  XCircle,
  Copy,
  Check,
  KeyRound,
  AlertCircle
} from 'lucide-react';
import { StatCard } from '../components/StatCard';
import { OrgAuthorization } from '@teletrack/shared-types';

export const SuperAdmin: React.FC = () => {
  const { client, user, switchOrganization, activeOrg } = useAuth();
  const navigate = useNavigate();
  const [organizations, setOrganizations] = useState<any[]>([]);
  const [authorizations, setAuthorizations] = useState<OrgAuthorization[]>([]);
  const [usage, setUsage] = useState<any>(null);
  const [loading, setLoading] = useState(true);

  // Pre-approve org admin form state
  const [adminEmail, setAdminEmail] = useState('');
  const [organizationName, setOrganizationName] = useState('');
  const [phone, setPhone] = useState('');
  const [maxDevices, setMaxDevices] = useState(25);
  const [expiresInDays, setExpiresInDays] = useState(14);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formSuccess, setFormSuccess] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const loadAdminData = async () => {
    try {
      const [orgs, usg, auths] = await Promise.all([
        client.getAdminOrganizations(),
        client.getAdminUsage(),
        client.getAdminOrgAuthorizations()
      ]);
      setOrganizations(orgs || []);
      setUsage(usg);
      setAuthorizations(auths || []);
    } catch (err) {
      console.error('Failed to load super admin data:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!user?.isSuperAdmin) {
      setLoading(false);
      return;
    }
    loadAdminData();
  }, [user?.isSuperAdmin, client]);

  const handleAuthorizeEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setFormSuccess(null);
    setSubmitting(true);
    try {
      const created = await client.createAdminOrgAuthorization({
        adminEmail: adminEmail.trim(),
        organizationName: organizationName.trim() || undefined,
        phone: phone.trim() || undefined,
        maxDevices: Number(maxDevices) || 25,
        expiresInDays: Number(expiresInDays) || 14
      });
      setAuthorizations(prev => [created, ...prev]);
      setAdminEmail('');
      setOrganizationName('');
      setPhone('');
      setFormSuccess(
        `Authorized ${created.adminEmail} to activate a new organization and generate an Org ID.`
      );
      setTimeout(() => setFormSuccess(null), 4000);
    } catch (err: any) {
      setFormError(err.message || 'Failed to pre-approve organization admin email');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRevokeAuth = async (authId: string) => {
    try {
      await client.revokeAdminOrgAuthorization(authId);
      setAuthorizations(prev =>
        prev.map(a => (a.id === authId ? { ...a, status: 'REVOKED' } : a))
      );
    } catch (err: any) {
      setFormError(err.message || 'Failed to revoke authorization');
    }
  };

  const handleCopy = (id: string, value: string) => {
    navigator.clipboard.writeText(value);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  if (!user?.isSuperAdmin) {
    return (
      <div className="p-8 text-center bg-white rounded-2xl border border-slate-200">
        <ShieldAlert className="h-10 w-10 text-rose-500 mx-auto mb-2" />
        <h2 className="text-lg font-bold text-slate-900">Access Restricted</h2>
        <p className="text-sm text-slate-500 mt-1">Platform Super Administrator authorization required.</p>
      </div>
    );
  }

  const totalDevices = usage?.totalDevices ?? usage?.totalActiveDevices ?? 0;

  return (
    <div className="space-y-8">
      <div>
        <div className="flex items-center gap-2 text-rose-600 font-semibold text-xs tracking-wider uppercase">
          <ShieldAlert className="h-4 w-4" />
          <span>Platform Super Administration</span>
        </div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900 mt-1">Global System Telemetry & Onboarding</h1>
        <p className="text-sm text-slate-500 mt-1">
          Pre-approve organization admin emails, issue Org IDs, and inspect multi-tenant activity
        </p>
      </div>

      {/* Global Stat Cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <StatCard
          title="Tenant Orgs"
          value={usage?.totalOrganizations ?? organizations.length}
          icon={Building}
          variant="blue"
        />
        <StatCard
          title="Total Users"
          value={usage?.totalUsers ?? 0}
          icon={Users}
          variant="purple"
        />
        <StatCard
          title="Active Devices"
          value={totalDevices}
          icon={Smartphone}
          variant="emerald"
        />
        <StatCard
          title="Total Call Logs"
          value={usage?.totalCallEvents ?? 0}
          icon={PhoneCall}
          variant="amber"
        />
      </div>

      {/* Pre-Approved Org Admin Email Allowlist */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div>
            <div className="flex items-center gap-2 text-indigo-700 font-bold text-xs uppercase tracking-wider">
              <MailPlus className="h-4 w-4" />
              <span>Pre-Approved Organization Admin Allowlist</span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Only emails pre-approved here can register a new organization, receive an Org ID, and create users.
            </p>
          </div>
          <span className="text-xs text-slate-400">
            {authorizations.filter(a => a.status === 'PENDING').length} pending
          </span>
        </div>

        <form onSubmit={handleAuthorizeEmail} className="p-6 bg-slate-50/70 border-b border-slate-100 space-y-4">
          {formError && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{formError}</span>
            </div>
          )}
          {formSuccess && (
            <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
              <span>{formSuccess}</span>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
            <div className="md:col-span-2">
              <label className="block text-[11px] font-semibold uppercase text-slate-600 mb-1">
                Org Admin Email *
              </label>
              <input
                type="email"
                required
                value={adminEmail}
                onChange={e => setAdminEmail(e.target.value)}
                placeholder="owner@newcompany.com"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm focus:outline-none focus:border-blue-500"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold uppercase text-slate-600 mb-1">
                Organization Name
              </label>
              <input
                type="text"
                value={organizationName}
                onChange={e => setOrganizationName(e.target.value)}
                placeholder="Optional company name"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm focus:outline-none focus:border-blue-500"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold uppercase text-slate-600 mb-1">
                Admin Mobile (2FA)
              </label>
              <input
                type="tel"
                value={phone}
                onChange={e => setPhone(e.target.value)}
                placeholder="+919876543210"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm font-mono focus:outline-none focus:border-blue-500"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] font-semibold uppercase text-slate-600 mb-1">
                  Max Devices
                </label>
                <input
                  type="number"
                  min={1}
                  max={10000}
                  value={maxDevices}
                  onChange={e => setMaxDevices(Number(e.target.value))}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 bg-white text-sm focus:outline-none focus:border-blue-500"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold uppercase text-slate-600 mb-1">
                  Valid Days
                </label>
                <input
                  type="number"
                  min={1}
                  max={90}
                  value={expiresInDays}
                  onChange={e => setExpiresInDays(Number(e.target.value))}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 bg-white text-sm focus:outline-none focus:border-blue-500"
                />
              </div>
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={submitting || !adminEmail.trim()}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 shadow-sm disabled:opacity-50 transition"
            >
              <MailPlus className="h-4 w-4" />
              <span>{submitting ? 'Authorizing...' : 'Pre-Approve Org Admin Email'}</span>
            </button>
          </div>
        </form>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm divide-y divide-slate-200">
            <thead className="bg-slate-50 text-xs uppercase font-semibold text-slate-500 tracking-wider">
              <tr>
                <th className="px-6 py-3">Authorized Email</th>
                <th className="px-6 py-3">Company</th>
                <th className="px-6 py-3">Status</th>
                <th className="px-6 py-3">Generated Org ID</th>
                <th className="px-6 py-3 text-center">Quota</th>
                <th className="px-6 py-3">Expires</th>
                <th className="px-6 py-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 bg-white text-slate-700 text-xs">
              {authorizations.map(auth => {
                const statusClass =
                  auth.status === 'USED'
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : auth.status === 'PENDING'
                    ? 'bg-blue-50 text-blue-700 border-blue-200'
                    : auth.status === 'REVOKED'
                    ? 'bg-rose-50 text-rose-700 border-rose-200'
                    : 'bg-amber-50 text-amber-700 border-amber-200';
                return (
                  <tr key={auth.id} className="hover:bg-slate-50/60">
                    <td className="px-6 py-3.5 font-semibold text-slate-900">
                      <div>{auth.adminEmail}</div>
                      {auth.phone && <div className="text-[11px] font-mono text-slate-400">{auth.phone}</div>}
                    </td>
                    <td className="px-6 py-3.5 text-slate-600">
                      {auth.organizationName || <span className="text-slate-400 italic">Chosen at signup</span>}
                    </td>
                    <td className="px-6 py-3.5">
                      <span className={`inline-flex px-2 py-0.5 rounded-full text-[11px] font-bold border ${statusClass}`}>
                        {auth.status}
                      </span>
                    </td>
                    <td className="px-6 py-3.5 font-mono font-bold text-indigo-700">
                      {auth.orgCode ? (
                        <button
                          type="button"
                          onClick={() => handleCopy(auth.id, auth.orgCode!)}
                          className="inline-flex items-center gap-1 hover:text-indigo-900"
                          title="Copy Org ID"
                        >
                          <span>{auth.orgCode}</span>
                          {copiedId === auth.id ? (
                            <Check className="h-3.5 w-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="h-3 w-3 text-slate-400" />
                          )}
                        </button>
                      ) : (
                        <span className="text-slate-400 font-sans font-normal">—</span>
                      )}
                    </td>
                    <td className="px-6 py-3.5 text-center font-semibold">{auth.maxDevices}</td>
                    <td className="px-6 py-3.5 text-slate-500">
                      {new Date(auth.expiresAt).toLocaleDateString()}
                    </td>
                    <td className="px-6 py-3.5 text-right">
                      {auth.status === 'PENDING' && (
                        <button
                          type="button"
                          onClick={() => handleRevokeAuth(auth.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold bg-rose-50 text-rose-700 hover:bg-rose-100 border border-rose-200 transition"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          <span>Revoke</span>
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
              {!loading && authorizations.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-6 py-8 text-center text-slate-400">
                    No pre-approved organization admin emails yet. Authorize an email above to onboard a new company.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Organizations Directory */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
          <h2 className="font-semibold text-slate-900 text-sm">Tenant Organizations Directory</h2>
          <span className="text-xs text-slate-400">Total {organizations.length} organizations</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm divide-y divide-slate-200">
            <thead className="bg-slate-50 text-xs uppercase font-semibold text-slate-500 tracking-wider">
              <tr>
                <th className="px-6 py-3.5">Organization Name</th>
                <th className="px-6 py-3.5">Org ID</th>
                <th className="px-6 py-3.5">Admin Email</th>
                <th className="px-6 py-3.5 text-center">Handsets</th>
                <th className="px-6 py-3.5 text-center">Members</th>
                <th className="px-6 py-3.5 text-center">Total Calls</th>
                <th className="px-6 py-3.5">Created At</th>
                <th className="px-6 py-3.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 bg-white text-slate-700">
              {organizations.map(org => (
                <tr key={org.id} className="hover:bg-slate-50/60 transition">
                  <td className="px-6 py-4 whitespace-nowrap font-semibold text-slate-900">
                    <div className="flex items-center gap-2">
                      <span>{org.name}</span>
                      {activeOrg?.id === org.id && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200 font-semibold">
                          Active View
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] font-mono text-slate-400">{org.slug}</p>
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap font-mono text-xs text-indigo-700 font-bold">
                    <span className="inline-flex items-center gap-1 bg-indigo-50 px-2 py-0.5 rounded border border-indigo-200">
                      <KeyRound className="h-3 w-3" />
                      {org.orgCode || org.slug}
                    </span>
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-xs text-slate-600">
                    {org.adminEmail || '—'}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-center font-bold text-slate-800">
                    {org.deviceCount ?? org.devicesCount ?? 0}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-center font-bold text-slate-800">
                    {org.memberCount ?? org.membersCount ?? 0}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-center font-bold text-blue-600">
                    {org.callCount ?? org.callsCount ?? 0}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-xs text-slate-400">
                    {new Date(org.createdAt).toLocaleDateString()}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-right">
                    <button
                      onClick={async () => {
                        await switchOrganization(org.id);
                        navigate('/');
                      }}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold bg-blue-50 text-blue-700 hover:bg-blue-100 border border-blue-200/60 transition"
                    >
                      <span>Inspect Tenant</span>
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
