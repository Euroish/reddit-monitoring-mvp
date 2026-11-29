import '../styles/workbench-ui.css';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Bookmark,
  BookOpen,
  Calendar,
  ChevronDown,
  ChevronRight,
  Clock,
  Command,
  Cpu,
  Database,
  ExternalLink,
  FileText,
  Flame,
  FolderKanban,
  Globe,
  HelpCircle,
  Key,
  Layers,
  LogIn,
  LogOut,
  Menu,
  MoreHorizontal,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Sliders,
  Sparkles,
  User,
  Users,
  X,
} from 'lucide-react';
import {
  useAnnotationsListQuery,
  useBudgetsQuery,
  useLogoutMutation,
  useProjectsQuery,
  useQuotasSummaryQuery,
  useRecentJobsQuery,
  useSavedQueriesQuery,
  useSourcesQuery,
} from '../api/hooks';
import { useReportRunsQuery } from '../api/reports';
import { AssistantBubbleIcon, SiftlineLogo } from '../components/BrandMark';
import { Progress } from '../components/ui/progress';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../components/ui/tooltip';
import { useLogo } from '../components/brandContext';
import { useTheme } from '../components/themeContext';
import { type Actor, type CapabilitiesResponse, validateSearchTerm } from '../contracts/api';
import { useI18n } from '../i18n/translations';
import { isResearchSource } from '../lib/collectionLimits';

export type WorkbenchRoute = '/reports' | '/app/feed' | '/explore' | '/projects' | '/content' | '/sources' | '/workspace' | '/assistant' | '/settings' | '/admin/queue';

interface WorkbenchShellProps {
  actor: Actor | null;
  publicRegistration?: boolean;
  capabilities?: CapabilitiesResponse;
  route: WorkbenchRoute;
  currentSearch: string;
  selectedProjectId: string;
  onSelectProjectId: (id: string) => void;
  onNavigate: (path: string) => void;
  onOpenAuth: (tab?: 'login' | 'register', reason?: string, pendingTarget?: string) => void;
  children: React.ReactNode;
}

function computeQuotaStats(
  canWrite: boolean,
  q: ReturnType<typeof useQuotasSummaryQuery>['data'],
  budgets: { enabled: boolean; daily_requests: number; requests_today?: number }[],
): { pct: number; used: string; cap: string; status: 'normal' | 'warning' | 'exhausted' | 'disabled' } {
  const fmt = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(n));
  if (!canWrite) {
    if (!q) return { pct: 0, used: '0', cap: '—', status: 'normal' };
    const used = q.myUsage.requestsReserved;
    const cap = q.effectivePolicy.dailyRequests;
    if (!q.effectivePolicy.manualCollectEnabled) return { pct: 0, used: fmt(used), cap: 'Off', status: 'disabled' };
    if (cap === null) return { pct: 0, used: fmt(used), cap: '∞', status: 'normal' };
    if (cap <= 0) return { pct: 100, used: fmt(used), cap: '0', status: 'exhausted' };
    const pct = Math.min(100, Math.round((used / cap) * 100));
    return { pct, used: fmt(used), cap: fmt(cap), status: pct >= 100 ? 'exhausted' : pct >= 80 ? 'warning' : 'normal' };
  }
  if (!budgets.length) return { pct: 0, used: '0', cap: '0', status: 'normal' };
  const enabled = budgets.filter((b) => b.enabled);
  const totalUsed = enabled.reduce((sum, budget) => sum + (budget.requests_today ?? 0), 0);
  const totalCap = enabled.reduce((sum, budget) => sum + budget.daily_requests, 0);
  if (totalCap <= 0) return { pct: 0, used: fmt(totalUsed), cap: '0', status: 'exhausted' };
  const pct = Math.min(100, Math.round((totalUsed / totalCap) * 100));
  return { pct, used: fmt(totalUsed), cap: fmt(totalCap), status: pct >= 100 ? 'exhausted' : pct >= 80 ? 'warning' : 'normal' };
}

function resolveShellActiveDomain(route: string, canWrite: boolean): 'reports' | 'feed' | 'research' | 'explore' | 'ops' | 'assistant' | 'settings' {
  if (route === '/reports' || route.startsWith('/reports/')) return 'reports';
  if (route === '/explore') return 'explore';
  if (route === '/assistant') return 'assistant';
  if (route === '/settings') return 'settings';
  if (route === '/app/feed') return 'feed';
  if (canWrite && (route === '/sources' || route === '/admin/queue')) return 'ops';
  return 'research';
}

function NotificationsPopover({
  canWrite,
  unreadNotifs,
  blockedSources,
  zeroQuotaProviders,
  viewerFailedJobs,
  t,
  onDismiss,
}: {
  canWrite: boolean;
  unreadNotifs: number;
  blockedSources: { id: string; label: string }[];
  zeroQuotaProviders: { provider: string }[];
  viewerFailedJobs: { id: string; sourceLabel: string }[];
  t: (en: string, zh: string) => string;
  onDismiss: () => void;
}) {
  const empty = blockedSources.length === 0 && zeroQuotaProviders.length === 0 && viewerFailedJobs.length === 0;
  return (
    <div className="ds-pop" style={{ top: 'calc(100% + 6px)', right: 0, width: 310, padding: 0, overflow: 'hidden' }}>
      <div style={{ padding: '11px 14px', borderBottom: '1px solid var(--line)', display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
        <b>{canWrite ? t('System Alerts', '运行与采集告警') : t('Personal Alerts', '个人采集与额度提醒')}</b>
        <span style={{ fontSize: 10.5, color: 'var(--faint)' }}>
          {unreadNotifs} {t('active', '条提示')}
        </span>
      </div>
      {blockedSources.map((src) => (
        <div key={src.id} style={{ padding: '10px 14px', borderBottom: '1px solid #f3f5ee', display: 'flex', gap: 9 }}>
          <AlertTriangle size={15} color="#d4821c" style={{ flexShrink: 0, marginTop: 2 }} />
          <div style={{ fontSize: 11, color: 'var(--ink-3)', lineHeight: 1.5 }}>
            <b>{src.label}</b> · {t('Automatic collection blocked pending review', '存在未决付费阶段任务，已暂停自动采集')}
          </div>
        </div>
      ))}
      {zeroQuotaProviders.map((b) => (
        <div key={b.provider} style={{ padding: '10px 14px', borderBottom: '1px solid #f3f5ee', display: 'flex', gap: 9 }}>
          <AlertTriangle size={15} color="#6b756a" style={{ flexShrink: 0, marginTop: 2 }} />
          <div style={{ fontSize: 11, color: 'var(--ink-3)', lineHeight: 1.5 }}>
            <b>{b.provider}</b> · {t('Daily request cap is 0', '已启用但日请求额度上限为 0')}
          </div>
        </div>
      ))}
      {viewerFailedJobs.map((j) => (
        <div key={j.id} style={{ padding: '10px 14px', borderBottom: '1px solid #f3f5ee', display: 'flex', gap: 9 }}>
          <AlertTriangle size={15} color="#d4821c" style={{ flexShrink: 0, marginTop: 2 }} />
          <div style={{ fontSize: 11, color: 'var(--ink-3)', lineHeight: 1.5 }}>
            <b>{j.sourceLabel}</b> · {t('Personal collection job failed', '个人采集任务未成功完成')}
          </div>
        </div>
      ))}
      {empty && (
        <div style={{ padding: '16px 14px', textAlign: 'center', fontSize: 11.5, color: 'var(--faint)' }}>
          {canWrite ? t('No active collection or quota alerts.', '当前无阻断来源或配额告警。') : t('No failed personal jobs.', '当前无异常个人采集任务。')}
        </div>
      )}
      {unreadNotifs > 0 && (
        <div style={{ padding: 6, textAlign: 'center' }}>
          <button type="button" className="ds-btn ds-btn--quiet" style={{ fontSize: 11, width: '100%' }} onClick={onDismiss}>
            {t('Dismiss notifications', '忽略当前红点')}
          </button>
        </div>
      )}
    </div>
  );
}

export function WorkbenchShell({
  actor,
  publicRegistration = false,
  route,
  currentSearch,
  selectedProjectId,
  onSelectProjectId,
  onNavigate,
  onOpenAuth,
  children,
}: WorkbenchShellProps) {
  const { lang, setLang, t } = useI18n();
  const { activeLogo, setSwitcherOpen } = useLogo();
  const { palette, setStudioOpen } = useTheme();
  const logoutMut = useLogoutMutation();

  const isAuthed = Boolean(actor);
  const canWrite = actor?.role === 'owner' || actor?.role === 'admin';
  const projectsQuery = useProjectsQuery(isAuthed);
  const sourcesQuery = useSourcesQuery(canWrite);
  const queriesQuery = useSavedQueriesQuery(isAuthed);
  const annotationsQuery = useAnnotationsListQuery(isAuthed);
  const budgetsQuery = useBudgetsQuery(canWrite);
  const quotasSummaryQuery = useQuotasSummaryQuery(isAuthed);
  const viewerJobsQuery = useRecentJobsQuery({ limit: 5 }, isAuthed && !canWrite);
  const recentRunsQuery = useReportRunsQuery({ limit: 6 }, isAuthed);

  const projects = useMemo(() => projectsQuery.data?.projects ?? [], [projectsQuery.data?.projects]);
  const sources = useMemo(() => sourcesQuery.data?.sources ?? [], [sourcesQuery.data?.sources]);
  const savedQueries = queriesQuery.data?.queries || [];
  const annotations = annotationsQuery.data?.annotations || [];
  const budgets = useMemo(() => budgetsQuery.data?.budgets ?? [], [budgetsQuery.data?.budgets]);
  const recentReportRuns = useMemo(() => recentRunsQuery.data?.runs ?? [], [recentRunsQuery.data?.runs]);
  const activeRunCount = useMemo(
    () => recentReportRuns.filter((r) => ['preparing', 'collecting', 'analyzing', 'writing', 'cancel_requested'].includes(r.state)).length,
    [recentReportRuns],
  );

  const [collapsed, setCollapsed] = useState(false);
  const [recentOpen, setRecentOpen] = useState(true);
  const [mobileSideOpen, setMobileSideOpen] = useState(false);
  const [quickTerm, setQuickTerm] = useState('');
  const [quickErr, setQuickErr] = useState<string | null>(null);

  const [openPop, setOpenPop] = useState<'create' | 'notif' | 'avatar' | 'side-avatar' | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState('');
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [alertsDismissed, setAlertsDismissed] = useState(false);

  const blockedSources = useMemo(
    () => (canWrite ? sources.filter((s) => s.automaticCollectionBlocked) : []),
    [canWrite, sources],
  );
  const zeroQuotaProviders = useMemo(
    () =>
      canWrite
        ? budgets.filter((b) => b.enabled && Math.min(b.daily_requests, b.monthly_requests, b.daily_resources, b.monthly_resources) === 0)
        : [],
    [canWrite, budgets],
  );
  const viewerFailedJobs = useMemo(
    () => (!canWrite ? (viewerJobsQuery.data?.jobs ?? []).filter((j) => j.status === 'failed') : []),
    [canWrite, viewerJobsQuery.data?.jobs],
  );
  const unreadNotifs = alertsDismissed ? 0 : blockedSources.length + zeroQuotaProviders.length + viewerFailedJobs.length;

  const searchParams = new URLSearchParams(currentSearch);
  const currentTab = searchParams.get('tab') || '';
  const currentView = searchParams.get('view') || '';
  const rawScope = searchParams.get('scope');
  const currentScope: 'info' | 'social' =
    rawScope === 'social' || rawScope === 'info'
      ? rawScope
      : currentView === 'stream' || currentView === 'hot-v2'
        ? 'social'
        : 'info';
  const currentDomainParam = searchParams.get('domain') || '';
  const urlProjectId = searchParams.get('projectId') || '';

  const resolvedProject = urlProjectId
    ? projects.find(project => project.id === urlProjectId)
    : projects.find(project => project.id === selectedProjectId) ?? projects[0];

  const activeDomain = resolveShellActiveDomain(route, canWrite);
  void selectedProjectId;
  void onSelectProjectId;
  void resolvedProject;

  const shellRef = useRef<HTMLDivElement>(null);

  // Close popovers on outside click
  useEffect(() => {
    if (!openPop) return;
    const handleClick = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('[data-pop-root]')) {
        setOpenPop(null);
      }
    };
    window.addEventListener('mousedown', handleClick);
    return () => window.removeEventListener('mousedown', handleClick);
  }, [openPop]);

  // Global keyboard shortcuts matching DeepSeek app.js (Ctrl+K, Esc, [ to toggle sidebar)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      const target = e.target as HTMLElement | null;
      const typing = target && /INPUT|TEXTAREA|SELECT/.test(target.tagName);

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
        setPaletteQuery('');
        return;
      }
      if (e.key === 'Escape') {
        if (paletteOpen) {
          setPaletteOpen(false);
          return;
        }
        if (shortcutsOpen) {
          setShortcutsOpen(false);
          return;
        }
        if (openPop) {
          setOpenPop(null);
          return;
        }
        setMobileSideOpen(false);
        return;
      }
      if (!typing && e.key === '[') {
        setCollapsed((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [paletteOpen, shortcutsOpen, openPop]);

  // Dynamic quota summary from real backend budgets / personal policy
  const quotaStats = useMemo(
    () => computeQuotaStats(canWrite, quotasSummaryQuery.data, budgets),
    [canWrite, budgets, quotasSummaryQuery.data],
  );

  const handleGlobalSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setQuickErr(null);
    const trimmed = quickTerm.trim();
    if (trimmed) {
      const err = validateSearchTerm(trimmed);
      if (err) {
        setQuickErr(err);
        return;
      }
    }
    const qs = new URLSearchParams();
    if (trimmed) qs.set('query', trimmed);
    onNavigate(`/content${qs.toString() ? `?${qs.toString()}` : ''}`);
    setQuickTerm('');
  };

  const navigateAndClose = useCallback(
    (path: string) => {
      setMobileSideOpen(false);
      setOpenPop(null);
      onNavigate(path);
    },
    [onNavigate],
  );

  const navigateDomain = useCallback(
    (path: string) => {
      setCollapsed(false);
      setOpenPop(null);
      onNavigate(path);
    },
    [onNavigate],
  );

  const userInitial = actor ? actor.email.slice(0, 2).toUpperCase() : 'G';
  const roleLabel = actor
    ? actor.role === 'owner'
      ? t('Owner', '所有者')
      : actor.role === 'admin'
        ? t('Admin', '管理员')
        : t('Member', '成员')
    : '';
  const researchSourceCount = useMemo(() => sources.filter(isResearchSource).length, [sources]);
  const feedSourceCount = useMemo(() => sources.filter((s) => !isResearchSource(s)).length, [sources]);
  const hasAttentionSource = blockedSources.length > 0;
  const hasActiveOpsSource = useMemo(() => sources.some((s) => s.state === 'active'), [sources]);

  const paletteCommands = useMemo(
    () => [
      { group: t('Reports', '报告'), label: t('Report Workbench', '报告工作台'), kbd: 'G B', run: () => navigateAndClose('/reports') },
      { group: t('Reports', '报告'), label: t('Create New Report', '创建研究报告'), kbd: 'N R', run: () => navigateAndClose('/reports/new') },
      { group: t('Reports', '报告'), label: t('My Reports & Schedules', '我的报告与周期计划'), kbd: 'G L', run: () => navigateAndClose('/reports?view=list') },
      { group: t('Feed', '信息流'), label: t('Public Information Home', '公开信息首页'), kbd: 'G I', run: () => navigateAndClose('/') },
      { group: t('Feed', '信息流'), label: t("Today's Stories", '完整信息流 · 今日精选'), kbd: 'G H', run: () => navigateAndClose('/app/feed') },
      { group: t('Feed', '信息流'), label: t('48h Momentum', '48 小时热度'), kbd: 'G T', run: () => navigateAndClose('/app/feed?view=hot') },
      { group: t('Feed', '信息流'), label: t('08:00 Daily Digest', '08:00 日报'), kbd: 'G D', run: () => navigateAndClose('/app/feed?view=digest') },
      { group: t('Social Media', '社媒动态'), label: t('Social For You', '社媒推荐流'), kbd: 'G F', run: () => navigateAndClose('/app/feed?scope=social&view=stream') },
      { group: t('Social Media', '社媒动态'), label: t('Social Hot Board', '社媒热榜'), kbd: 'G X', run: () => navigateAndClose('/app/feed?scope=social&view=hot-v2') },
      { group: t('Feed', '信息流'), label: t('Product Overview', '产品介绍'), kbd: 'G P', run: () => navigateAndClose('/product') },
      { group: t('Feed', '信息流'), label: t('Product Docs', '产品文档'), kbd: 'G ?', run: () => navigateAndClose('/docs') },
      { group: t('Feed', '信息流'), label: t('Product Guide', '产品使用说明'), kbd: 'G U', run: () => navigateAndClose('/guide') },
      { group: t('Navigate', '页面跳转'), label: t('All Research Studies', '全部研究'), kbd: 'G O', run: () => navigateAndClose('/projects?view=list') },
      { group: t('Navigate', '页面跳转'), label: t('Available Materials', '可用资料'), kbd: 'G M', run: () => navigateAndClose('/projects?view=resources') },
      { group: t('Navigate', '页面跳转'), label: t('Task Records', '任务记录'), kbd: 'G J', run: () => navigateAndClose('/projects?view=my-jobs') },
      { group: t('Navigate', '页面跳转'), label: t('Explore', '智能洞察探索'), run: () => navigateAndClose('/explore') },
      { group: t('Navigate', '页面跳转'), label: t('Content Search', '原文检索'), kbd: 'G E', run: () => navigateAndClose('/content') },
      ...(canWrite
        ? [
            { group: t('Navigate', '页面跳转'), label: t('Sources & Collection Jobs', '来源与采集任务'), kbd: 'G S', run: () => navigateAndClose('/sources') },
            { group: t('Navigate', '页面跳转'), label: t('AI Model Services', 'AI 模型服务'), kbd: 'G L', run: () => navigateAndClose('/sources?tab=models') },
            { group: t('Navigate', '页面跳转'), label: t('Automation & Rollup Ops', '全站监测与水合总控'), kbd: 'G V', run: () => navigateAndClose('/sources?tab=ops') },
          ]
        : []),
      { group: t('Navigate', '页面跳转'), label: t('Bookmarks & Saved Queries', '收藏与查询'), kbd: 'G W', run: () => navigateAndClose('/workspace') },
      {
        group: t('Navigate', '页面跳转'),
        label: canWrite ? t('Account, Invites & Keys', '账户与机器密钥') : t('Account & Quota Policy', '账户与个人配额'),
        kbd: 'G A',
        run: () => navigateAndClose(canWrite ? '/settings' : '/settings?tab=quota'),
      },
      ...(canWrite
        ? [{ group: t('Navigate', '页面跳转'), label: t('AI Release Review Queue', 'AI 发布审核队列'), kbd: 'G Q', run: () => navigateAndClose('/admin/queue') }]
        : []),
      { group: t('Navigate', '页面跳转'), label: t('SIFTLINE AI Assistant', 'SIFTLINE AI 助手'), kbd: 'G N', run: () => navigateAndClose('/assistant') },
      { group: t('Feed', '信息流'), label: t('AI Release Intelligence', 'AI 发布情报'), kbd: 'G R', run: () => navigateAndClose('/ai') },
      { group: t('Actions', '快捷操作'), label: t('Filter Pain Signals Only', '一键筛选痛点讨论'), kbd: '⚡', run: () => navigateAndClose('/content?signal=pain') },
      { group: t('Actions', '快捷操作'), label: t('Open Color Skin Studio (17 Presets)', '切换界面皮肤色调 (17 套预设)'), kbd: '🎨', run: () => setStudioOpen(true) },
      { group: t('Actions', '快捷操作'), label: t('Switch Brand Logo Mark (30 Concepts)', '切换品牌标志图标 (30 选 1)'), kbd: '✦', run: () => setSwitcherOpen(true) },
      { group: t('Actions', '快捷操作'), label: t('Switch Language (EN / 中文)', '切换界面语言 (EN / 中文)'), kbd: '🌐', run: () => setLang(lang === 'en' ? 'zh' : 'en') },
      { group: t('Actions', '快捷操作'), label: t('Keyboard Shortcuts', '查看键盘快捷键'), kbd: '?', run: () => setShortcutsOpen(true) },
    ],
    [canWrite, lang, t, navigateAndClose, setLang, setStudioOpen, setSwitcherOpen],
  );

  const filteredCommands = paletteCommands.filter(
    (c) => !paletteQuery.trim() || c.label.toLowerCase().includes(paletteQuery.toLowerCase()),
  );

  const renderAccountMenuContent = () => (
    <>
      {actor && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 9, padding: '6px 8px 10px', borderBottom: '1px solid var(--line)', marginBottom: 4 }}>
          <span className="u-avatar">{userInitial}</span>
          <div style={{ minWidth: 0 }}>
            <b style={{ display: 'block', fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis' }}>{actor.email}</b>
            <span style={{ fontSize: 10.5, color: 'var(--muted)' }}>{roleLabel} · {actor.clientKind}</span>
          </div>
        </div>
      )}
      <button type="button" className="pop-opt" onClick={() => navigateAndClose('/docs')}>
        <BookOpen size={13} />
        <span style={{ flex: 1 }}>{t('Product Docs', '产品文档')}</span>
        <em className="ni-badge">{t('New', '新增')}</em>
      </button>
      <button type="button" className="pop-opt" onClick={() => navigateAndClose('/settings')}>
        <User size={13} />
        <span>{t('Account & Access', '账户与权限')}</span>
      </button>
      <button type="button" className="pop-opt" onClick={() => navigateAndClose('/settings?tab=quota')}>
        <Sliders size={13} />
        <span>{t('Quotas & Limits', '个人配额与额度')}</span>
      </button>
      {canWrite && (
        <button type="button" className="pop-opt" onClick={() => navigateAndClose('/settings?tab=keys')}>
          <Key size={13} />
          <span>{t('Machine API Keys', '机器 API 密钥')}</span>
        </button>
      )}
      <button type="button" className="pop-opt" onClick={() => { setOpenPop(null); setStudioOpen(true); }}>
        <Palette size={13} />
        <span>{t('Skin & Color Studio', '切换皮肤配色 (17套)')}</span>
      </button>
      <button type="button" className="pop-opt" onClick={() => { setOpenPop(null); setSwitcherOpen(true); }}>
        <Sparkles size={13} />
        <span>{t('Logo Mark Explorer (30)', '切换品牌标志 (30套)')}</span>
      </button>
      <div style={{ borderTop: '1px solid var(--line)', margin: '5px 0' }} />
      <button type="button" className="pop-opt" onClick={() => navigateAndClose('/product')}>
        <ExternalLink size={13} />
        <span>{t('Product Intro', '产品介绍页')}</span>
      </button>
      <button
        type="button"
        className="pop-opt"
        style={{ color: '#a8462f' }}
        onClick={() => {
          setOpenPop(null);
          logoutMut.mutate();
        }}
      >
        <LogOut size={13} />
        <span>{t('Log Out', '退出登录')}</span>
      </button>
    </>
  );

  return (
    <TooltipProvider>
    <div
      ref={shellRef}
      className={`app-shell ${collapsed ? 'side-collapsed' : ''} ${mobileSideOpen ? 'side-open' : ''}`}
    >
      {/* ================= 1. Left Primary Navigation Rail ================= */}
      <aside className="rail" aria-label={t('Primary navigation rail', '一级业务导航')}>
        <button
          type="button"
          className="rail-logo"
          onClick={() => navigateAndClose('/')}
          title={t('SIFTLINE · Public Home', 'SIFTLINE · 返回公开首页')}
          aria-label={t('Public Information Home', '返回公开信息首页')}
        >
          <SiftlineLogo size={27} showWordmark={false} />
        </button>

        <nav className="rail-group" aria-label={t('Module switcher', '模块切换')}>
          <button
            type="button"
            className={`rail-btn rail-domain ${activeDomain === 'reports' ? 'is-active' : ''}`}
            onClick={() => navigateDomain('/reports')}
            title={t('Report Workbench', '报告工作台')}
            aria-label={t('Report Workbench', '报告')}
            aria-current={activeDomain === 'reports' ? 'page' : undefined}
          >
            <FileText size={22} strokeWidth={1.75} aria-hidden="true" />
            <span>{t('Reports', '报告')}</span>
          </button>
          <button
            type="button"
            className={`rail-btn rail-domain ${activeDomain === 'feed' ? 'is-active' : ''}`}
            onClick={() => navigateDomain('/app/feed')}
            title={t('Information Feed', '资讯信息流')}
            aria-label={t('Information Feed', '资讯信息流')}
            aria-current={activeDomain === 'feed' ? 'page' : undefined}
          >
            <BookOpen size={22} strokeWidth={1.75} aria-hidden="true" />
            <span>{t('Feed', '资讯')}</span>
          </button>
          <button
            type="button"
            className={`rail-btn rail-domain ${activeDomain === 'research' ? 'is-active' : ''}`}
            onClick={() => navigateDomain('/projects?view=list')}
            title={t('Research Space', '研究空间')}
            aria-label={t('Research Space', '研究')}
            aria-current={activeDomain === 'research' ? 'page' : undefined}
          >
            <FolderKanban size={22} strokeWidth={1.75} aria-hidden="true" />
            <span>{t('Research', '研究')}</span>
          </button>
          <button
            type="button"
            className={`rail-btn rail-domain ${activeDomain === 'explore' ? 'is-active' : ''}`}
            onClick={() => navigateDomain('/explore')}
            title={t('Explore', '智能洞察探索')}
            aria-label={t('Explore', '探索')}
            aria-current={activeDomain === 'explore' ? 'page' : undefined}
          >
            <Search size={22} strokeWidth={1.75} aria-hidden="true" />
            <span>{t('Explore', '探索')}</span>
          </button>
          {canWrite && (
            <button
              type="button"
              className={`rail-btn rail-domain ${activeDomain === 'ops' ? 'is-active' : ''}`}
              onClick={() => navigateDomain('/sources?tab=sources&domain=research')}
              title={t('Operations Admin', '运维管理')}
              aria-label={t('Operations Admin', '运维管理')}
              aria-current={activeDomain === 'ops' ? 'page' : undefined}
            >
              <Database size={22} strokeWidth={1.75} aria-hidden="true" />
              <span>{t('Ops', '运维')}</span>
            </button>
          )}

          <div className="rail-sep" aria-hidden="true" />

          <button
            type="button"
            className={`rail-btn rail-domain ${activeDomain === 'assistant' ? 'is-active' : ''}`}
            onClick={() => navigateDomain('/assistant')}
            title={t('SIFTLINE AI Assistant', 'SIFTLINE AI 助手')}
            aria-label={t('SIFTLINE AI Assistant', 'SIFTLINE AI 助手')}
            aria-current={activeDomain === 'assistant' ? 'page' : undefined}
          >
            <AssistantBubbleIcon size={22} strokeWidth={1.75} />
            <span>{t('AI', '助手')}</span>
          </button>
          <button
            type="button"
            className={`rail-btn rail-domain ${activeDomain === 'settings' ? 'is-active' : ''}`}
            onClick={() => navigateDomain('/settings?tab=account')}
            title={t('Account & Settings', '账户与设置')}
            aria-label={t('Account & Settings', '账户与设置')}
            aria-current={activeDomain === 'settings' ? 'page' : undefined}
          >
            <Settings size={22} strokeWidth={1.75} aria-hidden="true" />
            <span>{t('Settings', '设置')}</span>
          </button>
        </nav>

        <div className="rail-foot">
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  className="rail-btn rail-tool"
                  onClick={() => setStudioOpen(true)}
                  aria-label={t('Skin & Color Studio', '界面皮肤与配色方案')}
                />
              }
            >
              <Palette size={19} strokeWidth={1.75} aria-hidden="true" />
            </TooltipTrigger>
            <TooltipContent side="right" className="wb-rail-tooltip">
              {t('Skin & Color Studio', '界面皮肤与配色方案')}
            </TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  className="rail-btn rail-tool"
                  onClick={() => setSwitcherOpen(true)}
                  aria-label={t('Switch Brand Logo', '切换品牌图标')}
                />
              }
            >
              <Sparkles size={19} strokeWidth={1.75} aria-hidden="true" />
            </TooltipTrigger>
            <TooltipContent side="right" className="wb-rail-tooltip">
              {`${t('Brand Logo', '品牌图标')} (${activeLogo.num}/30)`}
            </TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  className="rail-btn rail-tool"
                  onClick={() => setCollapsed((v) => !v)}
                  aria-label={t('Toggle sidebar', '折叠侧边栏')}
                  aria-expanded={!collapsed}
                />
              }
            >
              {collapsed ? <PanelLeftOpen size={19} strokeWidth={1.75} aria-hidden="true" /> : <PanelLeftClose size={19} strokeWidth={1.75} aria-hidden="true" />}
            </TooltipTrigger>
            <TooltipContent side="right" className="wb-rail-tooltip">
              {collapsed ? t('Expand Sidebar ([)', '展开侧边栏 ([)') : t('Collapse Sidebar ([)', '折叠侧边栏 ([)')}
            </TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  className="rail-btn rail-tool"
                  onClick={() => setShortcutsOpen(true)}
                  aria-label={t('Help & Shortcuts', '帮助与快捷键')}
                />
              }
            >
              <HelpCircle size={19} strokeWidth={1.75} aria-hidden="true" />
            </TooltipTrigger>
            <TooltipContent side="right" className="wb-rail-tooltip">
              {t('Help & Shortcuts', '帮助与快捷键')}
            </TooltipContent>
          </Tooltip>
        </div>
      </aside>

      {/* ================= 2. Collapsible Context Sidebar ================= */}
      <aside className="side" aria-label={t('Secondary navigation', '二级导航')}>
        <div className="side-top">
          <button
            type="button"
            className="cmd-trigger"
            onClick={() => {
              setPaletteOpen(true);
              setPaletteQuery('');
            }}
          >
            <Search size={15} aria-hidden="true" />
            <span>{t('Search or jump...', '搜索或跳转…')}</span>
            <span className="cmd-kbds">
              <span className="kbd">Ctrl</span>
              <span className="kbd">K</span>
            </span>
          </button>

          {/* Domain Context Header */}
          <div className="side-context side-context-head">
            <div className="side-domain-title">
              {activeDomain === 'reports'
                ? t('Report Workbench', '报告工作台')
                : activeDomain === 'explore'
                  ? t('Explore', '探索')
                  : activeDomain === 'ops'
                    ? t('Operations Admin', '运维管理')
                    : activeDomain === 'settings'
                      ? t('Account & Settings', '账户与设置')
                      : activeDomain === 'assistant'
                        ? t('SIFTLINE AI Assistant', 'SIFTLINE AI 助手')
                        : activeDomain === 'research'
                          ? t('Research Space', '研究空间')
                          : t('Information Feed', '资讯信息流')}
            </div>
            <p className="side-domain-desc">
              {activeDomain === 'reports'
                ? t('Turn research goals into verified, evidence-backed reports.', '围绕研究目标自动发现资料、完成统计分析并交付证据报告。')
                : activeDomain === 'explore'
                  ? t('Multi-source keyword analytics & historical Reddit archives.', '自由分析历史归档与站内讨论，也可带着研究范围深入钻取。')
                  : activeDomain === 'ops'
                    ? t('Manage collection sources, schedules & channel policies.', '管理采集来源、调度与渠道策略。')
                    : activeDomain === 'settings'
                      ? t('Manage account access, quotas & appearance.', '管理账户、权限和工作台外观。')
                      : activeDomain === 'assistant'
                        ? t('Reserved space for AI chat & research guidance.', '预留智能对话与研究协作空间。')
                        : activeDomain === 'research'
                          ? t('Manage studies, reusable materials, bookmarks & task history.', '集中管理全部研究、可用资料、收藏查询与任务记录。')
                          : t('Browse curated stories, trending topics & daily digests.', '浏览精选资讯、热门话题、社媒动态与每日简报。')}
            </p>
            {activeDomain === 'research' && actor && (
              <div style={{ marginTop: 8 }}>
                <button
                  type="button"
                  className="ds-btn ds-btn--brand"
                  style={{ width: '100%', justifyContent: 'center', height: 32, fontSize: 12 }}
                  onClick={() => navigateAndClose('/projects?new=1')}
                >
                  <Plus size={14} aria-hidden="true" />
                  <span>{t('New Research Study', '新建研究')}</span>
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Domain-Scoped Secondary Navigation */}
        <nav className="side-nav" aria-label={t('Primary navigation', '工作台导航')}>
          {activeDomain === 'reports' && (
            <div className="nav-group">
              <p className="nav-label">{t('Reports', '研究报告')}</p>
              <button
                type="button"
                className={`nav-item ${route === '/reports' && window.location.pathname === '/reports' && currentView !== 'list' ? 'is-active' : ''}`}
                onClick={() => navigateAndClose('/reports')}
              >
                <Sparkles size={17} className="nav-ic" aria-hidden="true" />
                <span>{t('Report Workbench', '报告工作台')}</span>
              </button>
              <button
                type="button"
                className={`nav-item ${window.location.pathname === '/reports/new' ? 'is-active' : ''}`}
                onClick={() => navigateAndClose('/reports/new')}
              >
                <Plus size={17} className="nav-ic" aria-hidden="true" />
                <span>{t('Create Report', '创建报告')}</span>
              </button>
              <button
                type="button"
                className={`nav-item ${route === '/reports' && currentView === 'list' ? 'is-active' : ''}`}
                onClick={() => navigateAndClose('/reports?view=list')}
              >
                <FileText size={17} className="nav-ic" aria-hidden="true" />
                <span>{t('My Reports', '我的报告')}</span>
              </button>
            </div>
          )}

          {activeDomain === 'explore' && (
            <div className="nav-group">
              <p className="nav-label">{t('Explore Modules', '探索模块')}</p>
              <button
                type="button"
                className="nav-item is-active"
                aria-current="page"
                onClick={() => navigateAndClose('/explore')}
              >
                <Sparkles size={17} className="nav-ic" aria-hidden="true" />
                <span>{t('Insights Explore', '智能洞察探索')}</span>
              </button>
            </div>
          )}
          {activeDomain === 'feed' && (
            <>
              <div className="nav-group">
                <p className="nav-label">{t('Info Stream', '信息流资讯')}</p>
                <button
                  type="button"
                  className={`nav-item ${route === '/app/feed' && currentScope === 'info' && (!currentView || currentView === 'latest') ? 'is-active' : ''}`}
                  aria-current={route === '/app/feed' && currentScope === 'info' && (!currentView || currentView === 'latest') ? 'page' : undefined}
                  onClick={() => navigateAndClose('/app/feed?scope=info')}
                >
                  <BookOpen size={17} className="nav-ic" aria-hidden="true" />
                  <span>{t("Today's Stories", '今日精选')}</span>
                </button>
                <button
                  type="button"
                  className={`nav-item ${route === '/app/feed' && currentScope === 'info' && currentView === 'hot' ? 'is-active' : ''}`}
                  aria-current={route === '/app/feed' && currentScope === 'info' && currentView === 'hot' ? 'page' : undefined}
                  onClick={() => navigateAndClose('/app/feed?scope=info&view=hot')}
                >
                  <Flame size={17} className="nav-ic" aria-hidden="true" />
                  <span>{t('48h Momentum', '48 小时热榜')}</span>
                </button>
                <button
                  type="button"
                  className={`nav-item ${route === '/app/feed' && currentScope === 'info' && currentView === 'digest' ? 'is-active' : ''}`}
                  aria-current={route === '/app/feed' && currentScope === 'info' && currentView === 'digest' ? 'page' : undefined}
                  onClick={() => navigateAndClose('/app/feed?scope=info&view=digest')}
                >
                  <Calendar size={17} className="nav-ic" aria-hidden="true" />
                  <span>{t('08:00 Digest', '08:00 日报')}</span>
                </button>
                <button
                  type="button"
                  className={`nav-item ${route === '/app/feed' && currentScope === 'info' && currentView === 'stream' ? 'is-active' : ''}`}
                  aria-current={route === '/app/feed' && currentScope === 'info' && currentView === 'stream' ? 'page' : undefined}
                  onClick={() => navigateAndClose('/app/feed?scope=info&view=stream')}
                >
                  <Sparkles size={17} className="nav-ic" aria-hidden="true" />
                  <span>{t('Info For You', '资讯推荐流')}</span>
                </button>
              </div>

              <div className="nav-group">
                <p className="nav-label">{t('Topic Intelligence', '专题情报')}</p>
                <button
                  type="button"
                  className="nav-item"
                  onClick={() => navigateAndClose('/ai')}
                >
                  <Sparkles size={17} className="nav-ic" aria-hidden="true" />
                  <span>{t('AI Release Intelligence', 'AI 发布情报')}</span>
                </button>
              </div>

              <div className="nav-group">
                <p className="nav-label">{t('Social Media', '社媒动态')}</p>
                <button
                  type="button"
                  className={`nav-item ${route === '/app/feed' && currentScope === 'social' && currentView === 'stream' ? 'is-active' : ''}`}
                  aria-current={route === '/app/feed' && currentScope === 'social' && currentView === 'stream' ? 'page' : undefined}
                  onClick={() => navigateAndClose('/app/feed?scope=social&view=stream')}
                >
                  <Sparkles size={17} className="nav-ic" aria-hidden="true" />
                  <span>{t('Social For You', '社媒推荐流')}</span>
                </button>
                <button
                  type="button"
                  className={`nav-item ${route === '/app/feed' && currentScope === 'social' && currentView === 'hot-v2' ? 'is-active' : ''}`}
                  aria-current={route === '/app/feed' && currentScope === 'social' && currentView === 'hot-v2' ? 'page' : undefined}
                  onClick={() => navigateAndClose('/app/feed?scope=social&view=hot-v2')}
                >
                  <Flame size={17} className="nav-ic" aria-hidden="true" />
                  <span>{t('Social Hot Board', '社媒热榜')}</span>
                </button>
                <button
                  type="button"
                  className={`nav-item ${route === '/app/feed' && currentScope === 'social' && (!currentView || currentView === 'latest') ? 'is-active' : ''}`}
                  aria-current={route === '/app/feed' && currentScope === 'social' && (!currentView || currentView === 'latest') ? 'page' : undefined}
                  onClick={() => navigateAndClose('/app/feed?scope=social&view=latest')}
                >
                  <BookOpen size={17} className="nav-ic" aria-hidden="true" />
                  <span>{t('Social Curated & Insights', '社媒精选与洞察')}</span>
                </button>
              </div>
            </>
          )}

          {activeDomain === 'research' && (
            <>
              <div className="nav-group">
                <p className="nav-label">{t('Research Space', '研究空间')}</p>
                <button
                  type="button"
                  className={`nav-item ${route === '/projects' && (!currentView || currentView === 'list') && !urlProjectId ? 'is-active' : ''}`}
                  onClick={() => navigateAndClose('/projects?view=list')}
                >
                  <FolderKanban size={17} className="nav-ic" aria-hidden="true" />
                  <span>{t('All Studies', '全部研究')}</span>
                  {projects.length > 0 && <em className="ni-count">{projects.length}</em>}
                </button>
                <button
                  type="button"
                  className={`nav-item ${route === '/projects' && currentView === 'resources' ? 'is-active' : ''}`}
                  onClick={() => navigateAndClose('/projects?view=resources')}
                >
                  <Layers size={17} className="nav-ic" aria-hidden="true" />
                  <span>{t('Available Materials', '可用资料')}</span>
                </button>
                <button
                  type="button"
                  className={`nav-item ${route === '/workspace' ? 'is-active' : ''}`}
                  onClick={() => navigateAndClose('/workspace')}
                >
                  <Bookmark size={17} className="nav-ic" aria-hidden="true" />
                  <span>{t('Bookmarks & Queries', '收藏与查询')}</span>
                  {annotations.length + savedQueries.length > 0 && (
                    <em className="ni-count">{annotations.length + savedQueries.length}</em>
                  )}
                </button>
                <button
                  type="button"
                  className={`nav-item ${route === '/projects' && currentView === 'my-jobs' ? 'is-active' : ''}`}
                  onClick={() => navigateAndClose('/projects?view=my-jobs')}
                >
                  <Clock size={17} className="nav-ic" aria-hidden="true" />
                  <span>{t('Task Records', '任务记录')}</span>
                  {activeRunCount > 0 && <em className="ni-count">{activeRunCount}</em>}
                </button>
              </div>

              {projects.length > 0 && (
                <div className="nav-group">
                  <button
                    type="button"
                    className="nav-label"
                    onClick={() => setRecentOpen((v) => !v)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      width: '100%',
                      border: 0,
                      background: 'none',
                      cursor: 'pointer',
                      paddingRight: 4,
                    }}
                    aria-expanded={recentOpen}
                  >
                    <span>{t('Recent Studies', '最近研究')}</span>
                    {recentOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                  </button>
                  {recentOpen &&
                    projects.slice(0, 6).map((p) => {
                      const isCurrent = route === '/projects' && urlProjectId === p.id;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          className={`nav-item ${isCurrent ? 'is-active' : ''}`}
                          onClick={() => navigateAndClose(`/projects?view=summary&projectId=${encodeURIComponent(p.id)}`)}
                          title={p.name}
                        >
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name}</span>
                        </button>
                      );
                    })}
                </div>
              )}
            </>
          )}

          {activeDomain === 'ops' && canWrite && (
            <>
              <div className="nav-group">
                <p className="nav-label">{t('Sources & Auto-Schedule', '来源与自动调度')}</p>
                <button
                  type="button"
                  className={`nav-item ${route === '/sources' && currentTab !== 'budgets' && currentTab !== 'jobs' && currentTab !== 'providers' && currentTab !== 'models' && currentTab !== 'ops' && currentDomainParam !== 'feed' ? 'is-active' : ''}`}
                  aria-current={route === '/sources' && currentTab !== 'budgets' && currentTab !== 'jobs' && currentTab !== 'providers' && currentTab !== 'models' && currentTab !== 'ops' && currentDomainParam !== 'feed' ? 'page' : undefined}
                  onClick={() => navigateAndClose('/sources?tab=sources&domain=research')}
                >
                  <Database size={17} className="nav-ic" aria-hidden="true" />
                  <span>{t('Research Sources', '研究采集源')}</span>
                  {researchSourceCount > 0 && <em className="ni-count">{researchSourceCount}</em>}
                </button>
                <button
                  type="button"
                  className={`nav-item ${route === '/sources' && currentTab !== 'budgets' && currentTab !== 'jobs' && currentTab !== 'providers' && currentTab !== 'models' && currentTab !== 'ops' && currentDomainParam === 'feed' ? 'is-active' : ''}`}
                  aria-current={route === '/sources' && currentTab !== 'budgets' && currentTab !== 'jobs' && currentTab !== 'providers' && currentTab !== 'models' && currentTab !== 'ops' && currentDomainParam === 'feed' ? 'page' : undefined}
                  onClick={() => navigateAndClose('/sources?tab=sources&domain=feed')}
                >
                  <Globe size={17} className="nav-ic" aria-hidden="true" />
                  <span>{t('Feed Sources', '资讯信息流源')}</span>
                  {feedSourceCount > 0 && <em className="ni-count">{feedSourceCount}</em>}
                </button>
                <button
                  type="button"
                  className={`nav-item ${route === '/sources' && currentTab === 'jobs' ? 'is-active' : ''}`}
                  aria-current={route === '/sources' && currentTab === 'jobs' ? 'page' : undefined}
                  onClick={() => navigateAndClose('/sources?tab=jobs')}
                >
                  <RefreshCw size={17} className="nav-ic" aria-hidden="true" />
                  <span>{t('Global Collection Jobs', '全站采集任务')}</span>
                  {(hasAttentionSource || hasActiveOpsSource) && (
                    <i
                      className={`ni-pulse ${hasAttentionSource ? 'is-warn' : ''}`}
                      title={
                        hasAttentionSource
                          ? t('Some sources need attention', '存在需要处理的采集告警')
                          : t('Collection monitoring active', '全站采集调度运行中')
                      }
                      aria-hidden="true"
                    />
                  )}
                </button>
              </div>

              <div className="nav-group">
                <p className="nav-label">{t('Channels & Governance', '渠道与策略治理')}</p>
                <button
                  type="button"
                  className={`nav-item ${route === '/sources' && currentTab === 'providers' ? 'is-active' : ''}`}
                  aria-current={route === '/sources' && currentTab === 'providers' ? 'page' : undefined}
                  onClick={() => navigateAndClose('/sources?tab=providers')}
                >
                  <Key size={17} className="nav-ic" aria-hidden="true" />
                  <span>{t('Provider API Keys', '第三方采集密钥')}</span>
                </button>
                <button
                  type="button"
                  className={`nav-item ${route === '/sources' && currentTab === 'models' ? 'is-active' : ''}`}
                  aria-current={route === '/sources' && currentTab === 'models' ? 'page' : undefined}
                  onClick={() => navigateAndClose('/sources?tab=models')}
                >
                  <Cpu size={17} className="nav-ic" aria-hidden="true" />
                  <span>{t('AI Model Services', 'AI 模型服务')}</span>
                </button>
                <button
                  type="button"
                  className={`nav-item ${route === '/sources' && currentTab === 'budgets' ? 'is-active' : ''}`}
                  aria-current={route === '/sources' && currentTab === 'budgets' ? 'page' : undefined}
                  onClick={() => navigateAndClose('/sources?tab=budgets')}
                >
                  <Sliders size={17} className="nav-ic" aria-hidden="true" />
                  <span>{t('Quotas & Plan Policies', '渠道配额与套餐策略')}</span>
                </button>
                <button
                  type="button"
                  className={`nav-item ${route === '/admin/queue' ? 'is-active' : ''}`}
                  aria-current={route === '/admin/queue' ? 'page' : undefined}
                  onClick={() => navigateAndClose('/admin/queue')}
                >
                  <Sparkles size={17} className="nav-ic" aria-hidden="true" />
                  <span>{t('AI Release Review', 'AI 发布审核队列')}</span>
                </button>
                <button
                  type="button"
                  className={`nav-item ${route === '/sources' && currentTab === 'ops' ? 'is-active' : ''}`}
                  aria-current={route === '/sources' && currentTab === 'ops' ? 'page' : undefined}
                  onClick={() => navigateAndClose('/sources?tab=ops')}
                >
                  <Command size={17} className="nav-ic" aria-hidden="true" />
                  <span>{t('Automation & Rollup Ops', '全站监测与水合总控')}</span>
                </button>
              </div>
            </>
          )}

          {activeDomain === 'assistant' && (
            <div className="nav-group">
              <p className="nav-label">{t('AI Assistant', '智能助手')}</p>
              <button
                type="button"
                className={`nav-item ${route === '/assistant' ? 'is-active' : ''}`}
                aria-current={route === '/assistant' ? 'page' : undefined}
                onClick={() => navigateAndClose('/assistant')}
              >
                <AssistantBubbleIcon size={17} strokeWidth={1.75} className="nav-ic" />
                <span>{t('SIFTLINE AI Assistant', 'SIFTLINE AI 助手')}</span>
                <em className="ni-badge">{t('Soon', '筹备')}</em>
              </button>
            </div>
          )}

          {activeDomain === 'settings' && (
            <>
              <div className="nav-group">
                <p className="nav-label">{t('Account & Access', '账户与安全')}</p>
                <button
                  type="button"
                  className={`nav-item ${!currentTab || currentTab === 'account' ? 'is-active' : ''}`}
                  aria-current={!currentTab || currentTab === 'account' ? 'page' : undefined}
                  onClick={() => navigateAndClose('/settings?tab=account')}
                >
                  <User size={17} className="nav-ic" aria-hidden="true" />
                  <span>{t('Account & RBAC', '当前账户与角色')}</span>
                </button>
                <button
                  type="button"
                  className={`nav-item ${currentTab === 'quota' ? 'is-active' : ''}`}
                  aria-current={currentTab === 'quota' ? 'page' : undefined}
                  onClick={() => navigateAndClose('/settings?tab=quota')}
                >
                  <Sliders size={17} className="nav-ic" aria-hidden="true" />
                  <span>{t('My Quotas & Capabilities', '我的配额与可用能力')}</span>
                </button>
                {canWrite && (
                  <>
                    <button
                      type="button"
                      className={`nav-item ${currentTab === 'members' ? 'is-active' : ''}`}
                      aria-current={currentTab === 'members' ? 'page' : undefined}
                      onClick={() => navigateAndClose('/settings?tab=members')}
                    >
                      <Users size={17} className="nav-ic" aria-hidden="true" />
                      <span>{t('Members & Invites', '成员与权限')}</span>
                    </button>
                    <button
                      type="button"
                      className={`nav-item ${currentTab === 'keys' ? 'is-active' : ''}`}
                      aria-current={currentTab === 'keys' ? 'page' : undefined}
                      onClick={() => navigateAndClose('/settings?tab=keys')}
                    >
                      <Key size={17} className="nav-ic" aria-hidden="true" />
                      <span>{t('Machine API Keys', '机器 API 密钥')}</span>
                    </button>
                  </>
                )}
              </div>

              <div className="nav-group">
                <p className="nav-label">{t('Appearance', '外观与品牌')}</p>
                <button
                  type="button"
                  className={`nav-item ${currentTab === 'brand' ? 'is-active' : ''}`}
                  aria-current={currentTab === 'brand' ? 'page' : undefined}
                  onClick={() => navigateAndClose('/settings?tab=brand')}
                >
                  <Palette size={17} className="nav-ic" aria-hidden="true" />
                  <span>{t('Brand Mark & Skin', '品牌标识与皮肤')}</span>
                </button>
              </div>
            </>
          )}
        </nav>

        {/* Bottom Compact Usage Status & User Account */}
        <div className="side-foot" data-pop-root>
          {actor ? (
            <>
              <button
                type="button"
                className={`usage-card is-${quotaStats.status}`}
                onClick={() => navigateAndClose(canWrite ? '/sources?tab=budgets' : '/settings?tab=quota')}
                title={canWrite ? t('Manage channel quotas & plan policies', '查看并治理渠道配额与套餐策略') : t('View my quotas & capabilities', '查看个人配额与可用能力')}
              >
                <div className="uc-top">
                  <span>{canWrite ? t('Channel usage today', '今日渠道用量') : t('Personal requests today', '今日个人用量')}</span>
                  <b>
                    {quotaStats.status === 'disabled'
                      ? t('Disabled', '未启用')
                      : quotaStats.status === 'exhausted' && quotaStats.cap === '0'
                        ? `${quotaStats.used} / 0`
                        : `${quotaStats.used} / ${quotaStats.cap}`}
                  </b>
                </div>
                <Progress
                  value={quotaStats.pct}
                  aria-label={canWrite ? t('Channel usage today', '今日渠道用量') : t('Personal requests today', '今日个人用量')}
                  className="wb-usage-progress"
                />
              </button>

              <button
                type="button"
                className="user-row"
                aria-expanded={openPop === 'side-avatar'}
                onClick={() => setOpenPop(openPop === 'side-avatar' ? null : 'side-avatar')}
              >
                <span className="u-avatar">{userInitial}</span>
                <span className="u-txt">
                  <b>{actor.email.split('@')[0]}</b>
                  <small title={`${actor.email} (${roleLabel})`}>
                    {roleLabel} · {actor.email}
                  </small>
                </span>
                <MoreHorizontal size={16} className="u-more" aria-hidden="true" />
              </button>

              {openPop === 'side-avatar' && (
                <div className="ds-pop side-account-pop">
                  {renderAccountMenuContent()}
                </div>
              )}
            </>
          ) : (
            <div style={{ display: 'grid', gap: 6 }}>
              <button
                type="button"
                className="ds-btn"
                style={{ width: '100%', justifyContent: 'center' }}
                onClick={() => onOpenAuth('login', undefined, '/reports')}
              >
                <LogIn size={14} />
                <span>{t('Sign in to Workbench', '登录进入工作台')}</span>
              </button>
              {publicRegistration && (
                <button
                  type="button"
                  className="ds-btn ds-btn--ghost"
                  style={{ width: '100%', justifyContent: 'center' }}
                  onClick={() => onOpenAuth('register', undefined, '/reports')}
                >
                  <span>{t('Create Account', '注册账号')}</span>
                </button>
              )}
            </div>
          )}
        </div>
      </aside>
      {mobileSideOpen && (
        <div className="side-backdrop" onClick={() => setMobileSideOpen(false)} aria-hidden="true" />
      )}

      {/* ================= 3. Main Content Column ================= */}
      <div className="ds-main">
        <header className="topbar">
          <button
            type="button"
            className="icon-btn only-mobile"
            onClick={() => setMobileSideOpen((v) => !v)}
            aria-label={t('Open menu', '打开菜单')}
          >
            <Menu size={18} />
          </button>

          <form className="global-search" onSubmit={handleGlobalSearchSubmit}>
            <Search size={14} color="#8d968a" />
            <input
              value={quickTerm}
              onChange={(e) => {
                setQuickTerm(e.target.value);
                setQuickErr(null);
              }}
              placeholder={t('Search original posts or press Ctrl+K…', '搜索原文…')}
              aria-label={t('Global search', '全局搜索')}
            />
            <span className="gs-hint">
              <span className="kbd">Ctrl</span>
              <span className="kbd">K</span>
            </span>
          </form>

          {quickErr && (
            <span className="global-search-error" role="status">{quickErr}</span>
          )}

          <div className="top-actions" data-pop-root>
            {/* Color Skin Switcher Button (Requested Feature!) */}
            <button
              type="button"
              className="top-pill-btn top-theme-button"
              onClick={() => setStudioOpen(true)}
              aria-label={t('Change UI Skin & Color Palette', '切换工作台界面皮肤色调')}
              title={t('Change UI Skin & Color Palette', '切换工作台界面皮肤色调')}
            >
              <span
                className="skin-dot-swatch"
                style={{
                  background: palette.hasGradient
                    ? `linear-gradient(135deg, ${palette.accent}, ${palette.accentEnd || palette.accent2})`
                    : palette.accent,
                }}
              />
              <span className="top-theme-name">{lang === 'zh' ? palette.nameZh.split(' × ')[0] : palette.nameEn.split(' & ')[0]}</span>
              <Palette size={12} color="var(--faint)" />
            </button>

            {/* Language Switcher EN / 中文 (Requested Feature!) */}
            <button
              type="button"
              className="top-pill-btn"
              onClick={() => setLang(lang === 'en' ? 'zh' : 'en')}
              title={t('Switch Display Language', '切换中英文界面')}
            >
              <Globe size={13} />
              <span>{lang === 'en' ? '中文' : 'EN'}</span>
            </button>

            {/* Product Intro Link */}
            <button
              type="button"
              className="top-pill-btn top-desktop-button"
              onClick={() => navigateAndClose('/product')}
              title={t('Product Overview', '查看产品介绍')}
            >
              <span>{t('Product', '产品介绍')}</span>
            </button>

            {actor ? (
              <>
                {/* Session Status Pill */}
                <button
                  type="button"
                  className="top-pill-btn top-desktop-button"
                  onClick={() => navigateAndClose('/settings')}
                  title={t('Active workspace account & role', '当前已登录账户与权限角色')}
                >
                  <span
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: '50%',
                      background: 'var(--wb-teal)',
                    }}
                  />
                  <span>{roleLabel}</span>
                </button>

                {/* + New Quick Create */}
                <div style={{ position: 'relative' }}>
                  <button
                    type="button"
                    className="ds-btn ds-btn--brand"
                    style={{ height: 33, padding: '0 13px', fontSize: 12 }}
                    onClick={() => setOpenPop(openPop === 'create' ? null : 'create')}
                  >
                    <Plus size={14} />
                    <span>{t('New', '新建')}</span>
                  </button>

                  {openPop === 'create' && (
                    <div className="ds-pop" style={{ top: 'calc(100% + 6px)', right: 0, width: 220 }}>
                      <div className="pop-hd"><span>{t('Quick Create', '新建')}</span></div>
                      <button type="button" className="pop-opt" onClick={() => navigateAndClose('/reports/new')}>
                        <FileText size={13} />
                        <span style={{ flex: 1 }}>{t('Create Report', '创建报告')}</span>
                        <span className="kbd">R</span>
                      </button>
                      <button type="button" className="pop-opt" onClick={() => navigateAndClose('/projects?new=1')}>
                        <FolderKanban size={13} />
                        <span style={{ flex: 1 }}>{t('New Study', '新建研究')}</span>
                        <span className="kbd">P</span>
                      </button>
                      {canWrite && (
                        <button type="button" className="pop-opt" onClick={() => navigateAndClose('/sources?new=1')}>
                          <Database size={13} />
                          <span style={{ flex: 1 }}>{t('Collection Source', '采集来源')}</span>
                          <span className="kbd">S</span>
                        </button>
                      )}
                      <button type="button" className="pop-opt" onClick={() => navigateAndClose('/content')}>
                        <Bookmark size={13} />
                        <span style={{ flex: 1 }}>{t('Run & Save Query', '检索并保存查询')}</span>
                        <span className="kbd">Q</span>
                      </button>
                    </div>
                  )}
                </div>

                {/* Notification Bell */}
                <div style={{ position: 'relative' }}>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => setOpenPop(openPop === 'notif' ? null : 'notif')}
                    aria-label={t('Notifications', '通知')}
                  >
                    <Bell size={17} />
                    {unreadNotifs > 0 && <i className="notif-dot" />}
                  </button>

                  {openPop === 'notif' && (
                    <NotificationsPopover
                      canWrite={canWrite}
                      unreadNotifs={unreadNotifs}
                      blockedSources={blockedSources}
                      zeroQuotaProviders={zeroQuotaProviders}
                      viewerFailedJobs={viewerFailedJobs}
                      t={t}
                      onDismiss={() => {
                        setAlertsDismissed(true);
                        setOpenPop(null);
                      }}
                    />
                  )}
                </div>

                {/* Avatar Popover */}
                <div style={{ position: 'relative' }}>
                  <button
                    type="button"
                    className="avatar-btn"
                    onClick={() => setOpenPop(openPop === 'avatar' ? null : 'avatar')}
                    aria-label={t('Account Menu', '账户菜单')}
                  >
                    {userInitial}
                  </button>

                  {openPop === 'avatar' && (
                    <div className="ds-pop" style={{ top: 'calc(100% + 6px)', right: 0, width: 236 }}>
                      {renderAccountMenuContent()}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <button
                type="button"
                className="ds-btn ds-btn--brand"
                style={{ height: 33, padding: '0 14px', fontSize: 12 }}
                onClick={() => onOpenAuth('login', undefined, '/reports')}
              >
                <LogIn size={14} />
                <span>{t('Sign in', '登录')}</span>
              </button>
            )}
          </div>
        </header>

        {/* Scrollable View */}
        <main className="ds-view">{children}</main>
      </div>

      {/* ================= 4. Ctrl+K Command Palette ================= */}
      {paletteOpen && (
        <div className="palette-backdrop" onClick={() => setPaletteOpen(false)}>
          <div className="palette-box" onClick={(e) => e.stopPropagation()}>
            <div className="pl-input">
              <Search size={15} color="var(--faint)" />
              <input
                autoFocus
                value={paletteQuery}
                onChange={(e) => setPaletteQuery(e.target.value)}
                placeholder={t('Jump to view, toggle skin or search actions...', '搜索页面、切换皮肤、或运行快捷命令…')}
              />
              <span className="kbd">Esc</span>
            </div>
            <div className="pl-list">
              {filteredCommands.length === 0 ? (
                <div style={{ padding: 24, textAlign: 'center', fontSize: 12, color: 'var(--faint)' }}>
                  {t('No matching commands', '未找到匹配命令')}
                </div>
              ) : (
                filteredCommands.map((cmd, idx) => (
                  <React.Fragment key={cmd.label}>
                    {(idx === 0 || filteredCommands[idx - 1].group !== cmd.group) && (
                      <div className="pl-group">{cmd.group}</div>
                    )}
                    <button
                      type="button"
                      className="pl-item"
                      onClick={() => {
                        setPaletteOpen(false);
                        cmd.run();
                      }}
                    >
                      <Command size={13} color="var(--faint)" />
                      <span style={{ flex: 1 }}>{cmd.label}</span>
                      <span className="kbd">{cmd.kbd}</span>
                    </button>
                  </React.Fragment>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* ================= 5. Keyboard Shortcuts Modal ================= */}
      {shortcutsOpen && (
        <div className="sr-modal-backdrop" onClick={() => setShortcutsOpen(false)}>
          <div className="sr-modal" style={{ width: 'min(480px, 100%)', padding: '22px 24px' }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <div>
                <h3 style={{ fontFamily: 'var(--font-display)', fontSize: 18, fontWeight: 650 }}>
                  {t('Keyboard Shortcuts', '工作台快捷键')}
                </h3>
                <p style={{ fontSize: 11.5, color: 'var(--faint)', marginTop: 2 }}>
                  {t('Fast workbench navigation & controls', '快速切换面板、检索与皮肤调色')}
                </p>
              </div>
              <button type="button" className="sr-btn sr-btn--subtle sr-btn--xs" onClick={() => setShortcutsOpen(false)}>
                <X size={15} />
              </button>
            </div>
            <div style={{ display: 'grid', gap: 2 }}>
              {[
                [t('Open Command Palette', '打开命令面板'), 'Ctrl / ⌘ + K'],
                [t('Toggle Context Sidebar', '展开/收起次级边栏'), '['],
                [t('Close Active Modal / Popover', '关闭当前浮层'), 'Esc'],
                [t('Switch Color Skin', '切换皮肤色调'), t('Topbar Skin Button', '顶栏皮肤按钮')],
                [t('Switch Language', '切换中英文'), t('Topbar EN/中文', '顶栏语言切换')],
              ].map(([label, key]) => (
                <div key={label} className="toggle-line" style={{ borderBottom: '1px solid #f3f5ee' }}>
                  <span>{label}</span>
                  <span className="kbd">{key}</span>
                </div>
              ))}
            </div>
            <div style={{ marginTop: 14, textAlign: 'right' }}>
              <button type="button" className="ds-btn" onClick={() => setShortcutsOpen(false)}>
                {t('Got it', '知道了')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
    </TooltipProvider>
  );
}
