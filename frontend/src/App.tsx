import React, { useEffect, useState } from 'react'
import {
  LayoutGrid,
  Bell,
  Truck,
  SlidersHorizontal,
  Award,
  Archive,
  KeyRound,
  Search,
  Plus,
  LogOut,
  FileWarning,
  CheckCircle2,
  Menu,
  X,
  Wallet,
} from 'lucide-react'
import { api, getStoredToken, setStoredToken } from './api'
import { BoardKpis, CustomerTemplate, OrderItem, UserInfo } from './types'
import { LoginPage } from './components/LoginPage'
import { BoardView } from './components/BoardView'
import { ImportContractModal } from './components/ImportContractModal'
import { OrderDetailDrawer } from './components/OrderDetailDrawer'
import { FactoryPaymentLedgerView } from './components/FactoryPaymentLedgerView'
import {
  AlertsCenterView,
  McpAndUsersView,
  ShipmentsView,
  SuppliersView,
  TemplatesView,
  WeeklyRiskView,
} from './components/SecondaryViews'

type NavTab =
  | 'board'
  | 'alerts'
  | 'shipments'
  | 'templates'
  | 'suppliers'
  | 'weekly'
  | 'archived'
  | 'payments'
  | 'mcp'

const DEPARTMENTS = ['ALL', '71司', '73司', '76司', '79司', '80司']
const BRAND_LOGO = (import.meta as any).env?.VITE_BRAND_LOGO || '/brand/srm-logo.svg'
const BRAND_NAME = (import.meta as any).env?.VITE_BRAND_NAME || 'OrderSRM'

export default function App() {
  const [user, setUser] = useState<UserInfo | null>(null)
  const [authChecking, setAuthChecking] = useState(true)
  const [nav, setNav] = useState<NavTab>('board')
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)

  // 看板筛选与视图态
  const [searchQ, setSearchQ] = useState('')
  const [deptFilter, setDeptFilter] = useState('ALL')
  const [severityFilter, setSeverityFilter] = useState('')
  const [groupMode, setGroupMode] = useState<'urgency' | 'department' | 'customer' | 'supplier'>('urgency')
  const [focusMode, setFocusMode] = useState<'global' | 'my_todo'>('global')

  // 数据态
  const [orders, setOrders] = useState<OrderItem[]>([])
  const [kpis, setKpis] = useState<BoardKpis>({
    total_active: 0,
    red_orders: 0,
    open_red_alerts: 0,
    special_concession: 0,
    pending_stagings: 0,
    unsigned_contracts: 0,
  })
  const [templates, setTemplates] = useState<CustomerTemplate[]>([])
  const [users, setUsers] = useState<UserInfo[]>([])
  const [roleAlertCount, setRoleAlertCount] = useState(0)
  const [paymentAnomalyCount, setPaymentAnomalyCount] = useState(0)

  // 弹窗与抽屉
  const [showImport, setShowImport] = useState(false)
  const [selectedOrderId, setSelectedOrderId] = useState<number | null>(null)
  const [paymentRefreshTick, setPaymentRefreshTick] = useState(0)
  const [toast, setToast] = useState('')

  const notify = (msg: string) => {
    setToast(msg)
    setTimeout(() => setToast(''), 3000)
  }

  useEffect(() => {
    const onExpired = () => setUser(null)
    window.addEventListener('srm-auth-expired', onExpired)

    if (getStoredToken()) {
      api
        .me()
        .then((res) => setUser(res.user))
        .catch(() => setStoredToken(null))
        .finally(() => setAuthChecking(false))
    } else {
      setAuthChecking(false)
    }

    return () => window.removeEventListener('srm-auth-expired', onExpired)
  }, [])

  const loadOrders = async (archived = false) => {
    if (!user) return
    const res = await api.listOrders({
      q: searchQ,
      department: deptFilter === 'ALL' ? '' : deptFilter,
      severity: archived ? '' : severityFilter,
      archived,
    })
    setOrders(res.items || [])
    if (!archived) setKpis(res.kpis)
  }

  const refreshSidebarBadges = async (targetUser: UserInfo | null = user) => {
    if (!targetUser) return
    const tasks: Promise<any>[] = [
      api
        .listAlerts({ status: 'open' })
        .then((r) => setRoleAlertCount((r.items || []).length))
        .catch(() => {}),
    ]
    if (targetUser.role !== 'qa') {
      tasks.push(
        api
          .listFactoryPayments({ payment_archived: 'active' })
          .then((r) => setPaymentAnomalyCount(r.summary?.anomaly_count || 0))
          .catch(() => {})
      )
    } else {
      setPaymentAnomalyCount(0)
    }
    await Promise.all(tasks)
  }

  const loadMeta = async () => {
    if (!user) return
    const [tRes, uRes] = await Promise.all([
      api.listTemplates(),
      api.listUsers(),
    ])
    setTemplates(tRes.items || [])
    setUsers(uRes.items || [])
    await refreshSidebarBadges(user)
  }

  useEffect(() => {
    if (!user) return
    setNav('board')
    setFocusMode('global')
    loadMeta()
  }, [user?.id])

  useEffect(() => {
    if (!user) return
    if (nav === 'board') {
      loadOrders(false)
    } else if (nav === 'archived') {
      loadOrders(true)
    }
    refreshSidebarBadges(user)
  }, [user?.id, nav, searchQ, deptFilter, severityFilter])

  const handleLogout = () => {
    setStoredToken(null)
    setUser(null)
  }

  if (authChecking) {
    return <div className="min-h-screen flex items-center justify-center text-sm text-slate-400">正在加载 {BRAND_NAME}...</div>
  }

  if (!user) {
    return <LoginPage onSuccess={(u) => setUser(u)} />
  }

  const canImport = ['admin', 'supply_manager', 'merchandiser'].includes(user.role)
  const accountNavLabel = ['qa', 'sales', 'finance'].includes(user.role) ? '账号' : 'MCP / 账号'

  const allNavItems: { id: NavTab; label: string; icon: React.ReactNode; badge?: number }[] = [
    { id: 'board', label: '订单看板', icon: <LayoutGrid className="w-4 h-4" /> },
    { id: 'alerts', label: '预警中心', icon: <Bell className="w-4 h-4" />, badge: roleAlertCount },
    { id: 'weekly', label: '周会风险', icon: <FileWarning className="w-4 h-4" /> },
    { id: 'shipments', label: '拼柜出运', icon: <Truck className="w-4 h-4" /> },
    { id: 'templates', label: '客户模板', icon: <SlidersHorizontal className="w-4 h-4" /> },
    { id: 'suppliers', label: '供方评级', icon: <Award className="w-4 h-4" /> },
    { id: 'archived', label: '归档订单', icon: <Archive className="w-4 h-4" /> },
    { id: 'payments', label: '供方付款', icon: <Wallet className="w-4 h-4" />, badge: paymentAnomalyCount },
    { id: 'mcp', label: accountNavLabel, icon: <KeyRound className="w-4 h-4" /> },
  ]

  // 按角色裁剪侧栏与手机底栏模块：
  // - 品质端口（QA）：只看品质相关信息（隐藏拼柜出运、客户模板、供方评级、供方付款）
  // - 财务端口（Finance）：看财务相关 + 保留拼柜出运页（隐藏客户模板、供方评级）
  const hiddenByRole: Record<string, NavTab[]> = {
    qa: ['shipments', 'templates', 'suppliers', 'payments'],
    finance: ['templates', 'suppliers'],
  }
  const hiddenTabs = new Set<NavTab>(hiddenByRole[user.role] || [])
  const navItems = allNavItems.filter((item) => !hiddenTabs.has(item.id))

  return (
    <div className="min-h-screen bg-[#F6F7FB] flex flex-col md:flex-row">
      {/* ========== 方案 A 左侧纯净白色细导航栏（PC 端） ========== */}
      <aside className="hidden md:flex md:w-56 bg-white border-r border-[#E6E9EF] flex-col shrink-0 sticky top-0 h-screen">
        <div className="h-16 px-5 flex items-center border-b border-[#E6E9EF]">
          <img
            src={BRAND_LOGO}
            alt={BRAND_NAME}
            className="h-7 object-contain"
          />
        </div>

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
          {navItems.map((item) => {
            const active = nav === item.id
            return (
              <button
                key={item.id}
                onClick={() => setNav(item.id)}
                className={`w-full px-3 py-2.5 rounded-xl text-sm flex items-center justify-between transition ${
                  active
                    ? 'bg-[#FFF3EC] text-[#EA5504] font-semibold'
                    : 'text-slate-600 hover:bg-[#F6F7FB] font-medium'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  {item.icon}
                  {item.label}
                </span>
                {item.badge ? (
                  <span className="text-[11px] px-1.5 py-0.2 rounded-full bg-[#E2445C] text-white font-semibold">
                    {item.badge}
                  </span>
                ) : null}
              </button>
            )
          })}
        </nav>

        {/* 左下角当前账号信息 */}
        <div className="p-3 border-t border-[#E6E9EF]">
          <div className="flex items-center justify-between px-2 py-1.5">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-slate-800 truncate">{user.full_name}</div>
              <div className="text-[11px] text-slate-400 truncate">
                {user.role_label} · {user.department === 'ALL' ? '全公司' : user.department}
              </div>
            </div>
            <button
              onClick={handleLogout}
              title="退出登录"
              className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* ========== 主工作区 ========== */}
      <div className="flex-1 flex flex-col min-w-0 pb-16 md:pb-0">
        {/* 顶栏：多维搜索 + 分司筛选 + 导入采购合同 CTA */}
        <header className="bg-white border-b border-[#E6E9EF] sticky top-0 z-30">
          <div className="h-16 px-4 md:px-6 flex items-center justify-between gap-3">
            {/* 手机端 Logo 与菜单 */}
            <div className="flex items-center gap-2.5 md:hidden">
              <button
                onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
                className="p-1.5 rounded-lg text-slate-600 hover:bg-slate-100"
              >
                {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
              </button>
              <img src={BRAND_LOGO} alt={BRAND_NAME} className="h-6 object-contain" />
            </div>

            {/* 全局多维搜索栏 */}
            <div className="flex-1 max-w-xl relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-2.5" />
              <input
                type="text"
                value={searchQ}
                onChange={(e) => {
                  setSearchQ(e.target.value)
                  if (nav !== 'board' && nav !== 'archived') setNav('board')
                }}
                placeholder="搜索合同号 / 采购单号 / 客户货号 / 客户PO / 供应商 / 出运号..."
                className="w-full pl-9 pr-3.5 py-2 text-xs md:text-sm bg-[#F6F7FB] border border-transparent focus:bg-white focus:border-[#EA5504] rounded-xl focus:outline-none transition"
              />
            </div>

            {/* 右侧主按钮 */}
            <div className="flex items-center gap-2 shrink-0">
              {user.role !== 'sales' && (nav === 'board' || nav === 'archived') && (
                <select
                  value={deptFilter}
                  onChange={(e) => setDeptFilter(e.target.value)}
                  className="hidden sm:block text-xs bg-white border border-[#E6E9EF] rounded-xl px-3 py-2 text-slate-700 font-medium focus:outline-none focus:border-[#EA5504]"
                >
                  {DEPARTMENTS.map((d) => (
                    <option key={d} value={d}>
                      {d === 'ALL' ? '全部分司' : d}
                    </option>
                  ))}
                </select>
              )}

              {canImport && (
                <button
                  onClick={() => setShowImport(true)}
                  className="px-3.5 md:px-4 py-2 rounded-xl bg-[#EA5504] hover:bg-[#D14900] text-white text-xs md:text-sm font-medium flex items-center gap-1.5 shadow-sm transition"
                >
                  <Plus className="w-4 h-4" />
                  <span className="hidden sm:inline">导入采购合同</span>
                  <span className="sm:hidden">导单</span>
                </button>
              )}
            </div>
          </div>

          {/* 看板视角二级页签（总看板 / 按分司 / 按客户 / 按供应商 + 全局/我的待办切换） */}
          {nav === 'board' && (() => {
            const showFocusSwitch = ['sales', 'merchandiser', 'qa', 'finance'].includes(user.role)
            const myTodoOrdersCount = orders.filter((o) => (o.my_todo_count || 0) > 0).length
            return (
              <div className="px-4 md:px-6 flex items-center justify-between gap-3 border-t border-[#F1F3F6] text-xs overflow-x-auto">
                <div className="flex items-center gap-5">
                  {[
                    { k: 'urgency', label: '总看板（按交期急迫度）' },
                    { k: 'department', label: '按分司看板' },
                    { k: 'customer', label: '按客户维度' },
                    { k: 'supplier', label: '按供应商维度' },
                  ].map((tab) => (
                    <button
                      key={tab.k}
                      onClick={() => setGroupMode(tab.k as any)}
                      className={`py-2.5 border-b-2 whitespace-nowrap transition ${
                        groupMode === tab.k
                          ? 'border-[#EA5504] text-[#EA5504] font-semibold'
                          : 'border-transparent text-slate-500 hover:text-slate-800'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-2.5 py-1.5 shrink-0">
                  {showFocusSwitch && (
                    <div className="inline-flex items-center bg-[#F6F7FB] border border-[#E6E9EF] rounded-xl p-0.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setFocusMode('global')}
                        className={`px-2.5 py-1 rounded-lg font-medium transition ${
                          focusMode === 'global'
                            ? 'bg-white text-slate-900 shadow-sm'
                            : 'text-slate-500 hover:text-slate-800'
                        }`}
                      >
                        {user.role === 'qa'
                          ? '全部品质节点'
                          : user.role === 'finance'
                          ? '全部财务节点'
                          : '全局进度'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setFocusMode('my_todo')}
                        className={`px-2.5 py-1 rounded-lg font-medium transition inline-flex items-center gap-1 ${
                          focusMode === 'my_todo'
                            ? 'bg-[#EA5504] text-white shadow-sm'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        <span>只看我的待办</span>
                        <span
                          className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold ${
                            focusMode === 'my_todo'
                              ? 'bg-white/25 text-white'
                              : myTodoOrdersCount > 0
                              ? 'bg-[#E2445C] text-white'
                              : 'bg-slate-200 text-slate-500'
                          }`}
                        >
                          {myTodoOrdersCount}
                        </span>
                      </button>
                    </div>
                  )}
                  <div className="hidden xl:flex items-center gap-2 text-[11px] text-slate-400">
                    <span>
                      当前视角：
                      {user.role === 'sales'
                        ? `${user.department}专属看板`
                        : user.role === 'qa'
                        ? '品质专属视角（仅品质4节点）'
                        : user.role === 'finance'
                        ? '财务专属视角（合同/交单/付款）'
                        : '全公司全局监控'}
                    </span>
                  </div>
                </div>
              </div>
            )
          })()}
        </header>

        {/* 手机端下拉菜单 */}
        {mobileMenuOpen && (
          <div className="md:hidden bg-white border-b border-[#E6E9EF] px-4 py-3 grid grid-cols-2 gap-2">
            {navItems.map((item) => (
              <button
                key={item.id}
                onClick={() => {
                  setNav(item.id)
                  setMobileMenuOpen(false)
                }}
                className={`px-3 py-2 rounded-xl text-xs flex items-center gap-2 ${
                  nav === item.id ? 'bg-[#FFF3EC] text-[#EA5504] font-semibold' : 'bg-[#F6F7FB] text-slate-600'
                }`}
              >
                {item.icon}
                {item.label}
              </button>
            ))}
            <button
              onClick={handleLogout}
              className="col-span-2 px-3 py-2 rounded-xl text-xs text-slate-500 border border-[#E6E9EF] flex items-center justify-center gap-1.5"
            >
              <LogOut className="w-3.5 h-3.5" /> 退出登录（{user.full_name}）
            </button>
          </div>
        )}

        {/* 主内容区域 */}
        <main className="p-4 md:p-6 flex-1 max-w-[1680px] w-full mx-auto">
          {(nav === 'board' || nav === 'archived') && (
            <BoardView
              user={user}
              orders={orders}
              kpis={kpis}
              groupMode={groupMode}
              focusMode={nav === 'board' ? focusMode : 'global'}
              archivedView={nav === 'archived'}
              onSelectOrder={(id) => setSelectedOrderId(id)}
              onRefresh={() => {
                loadOrders(nav === 'archived')
                refreshSidebarBadges()
              }}
              onToast={notify}
              onQuickFilter={(sev) => setSeverityFilter(sev)}
              activeSeverity={severityFilter}
            />
          )}

          {nav === 'alerts' && (
            <AlertsCenterView
              user={user}
              onSelectOrder={(id) => setSelectedOrderId(id)}
              onToast={notify}
              onChanged={() => refreshSidebarBadges()}
            />
          )}

          {nav === 'weekly' && <WeeklyRiskView user={user} onSelectOrder={(id) => setSelectedOrderId(id)} />}

          {nav === 'shipments' && (
            <ShipmentsView user={user} onSelectOrder={(id) => setSelectedOrderId(id)} onToast={notify} />
          )}

          {nav === 'templates' && (
            <TemplatesView user={user} onToast={notify} onUpdated={loadMeta} />
          )}

          {nav === 'suppliers' && <SuppliersView user={user} onToast={notify} />}

          {nav === 'payments' && (
            <FactoryPaymentLedgerView
              user={user}
              refreshTick={paymentRefreshTick}
              onSelectOrder={(id) => setSelectedOrderId(id)}
              onToast={notify}
              onChanged={() => refreshSidebarBadges()}
            />
          )}

          {nav === 'mcp' && (
            <McpAndUsersView user={user} onToast={notify} onUserUpdated={(u) => setUser(u)} />
          )}
        </main>
      </div>

      {/* ========== 手机端底部固定快捷栏 ========== */}
      <nav className="md:hidden fixed bottom-0 inset-x-0 bg-white border-t border-[#E6E9EF] flex justify-around py-2 z-30">
        {[
          { id: 'board' as NavTab, label: '看板', icon: <LayoutGrid className="w-4 h-4" />, badge: 0 },
          { id: 'alerts' as NavTab, label: '预警', icon: <Bell className="w-4 h-4" />, badge: roleAlertCount },
          { id: 'weekly' as NavTab, label: '周会', icon: <FileWarning className="w-4 h-4" />, badge: 0 },
          { id: 'shipments' as NavTab, label: '拼柜', icon: <Truck className="w-4 h-4" />, badge: 0 },
          { id: 'payments' as NavTab, label: '付款', icon: <Wallet className="w-4 h-4" />, badge: paymentAnomalyCount },
          { id: 'mcp' as NavTab, label: '账号', icon: <KeyRound className="w-4 h-4" />, badge: 0 },
        ]
          .filter((item) => !hiddenTabs.has(item.id))
          .map((item) => (
            <button
              key={item.id}
              onClick={() => setNav(item.id)}
              className={`relative flex flex-col items-center gap-0.5 text-[10px] ${
                nav === item.id ? 'text-[#EA5504] font-semibold' : 'text-slate-500'
              }`}
            >
              <span className="relative">
                {item.icon}
                {item.badge > 0 && (
                  <span className="w-2 h-2 rounded-full bg-[#E2445C] absolute -top-0.5 -right-1" />
                )}
              </span>
              {item.label}
            </button>
          ))}
      </nav>

      {/* 导入采购合同 PDF 弹窗 */}
      {showImport && (
        <ImportContractModal
          templates={templates}
          onClose={() => setShowImport(false)}
          onImported={(msg) => {
            setShowImport(false)
            notify(msg)
            setNav('board')
            loadOrders(false)
            refreshSidebarBadges()
          }}
        />
      )}

      {/* 右侧滑出式订单详情与时间线抽屉 */}
      {selectedOrderId !== null && (
        <OrderDetailDrawer
          orderId={selectedOrderId}
          user={user}
          users={users}
          onClose={() => setSelectedOrderId(null)}
          onChanged={() => {
            if (nav === 'board' || nav === 'archived') loadOrders(nav === 'archived')
            if (nav === 'payments') setPaymentRefreshTick((t) => t + 1)
            refreshSidebarBadges()
          }}
        />
      )}

      {/* 全局轻提示 Toast */}
      {toast && (
        <div className="fixed bottom-20 md:bottom-6 right-5 z-50 bg-slate-900 text-white text-xs px-4 py-2.5 rounded-xl shadow-lg flex items-center gap-2 max-w-sm">
          <CheckCircle2 className="w-4 h-4 text-[#00C875] shrink-0" />
          <span>{toast}</span>
        </div>
      )}
    </div>
  )
}
