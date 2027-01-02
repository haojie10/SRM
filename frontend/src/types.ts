export interface UserInfo {
  id: number
  username: string
  full_name: string
  role: 'admin' | 'supply_manager' | 'merchandiser' | 'qa' | 'sales' | 'finance'
  role_label: string
  department: string
  title: string
  employee_no: string
  is_active: boolean
  editable_fields: string[]
  api_token?: string
}

export interface TrafficLight {
  light: 'green' | 'yellow' | 'red' | 'gray' | 'idle'
  label: string
  sub_label?: string
  days_diff: number | null
}

export interface MilestoneAction {
  action: string
  label: string
  style: 'primary' | 'success' | 'danger' | 'warning' | 'neutral'
  requires_reason: boolean
  requires_path: string | null
}

export interface MilestoneItem {
  id: number
  stage_key: string
  stage_name: string
  sort_order: number
  owner_role: string
  owner_name: string
  holder_role: string
  holder_role_label: string
  holder_name: string
  is_my_turn: boolean
  planned_date: string | null
  is_manual_date?: boolean
  actual_date: string | null
  submitted_at?: string | null
  status: 'pending' | 'waiting_partner' | 'in_review' | 'rejected' | 'in_progress' | 'done' | 'issue' | 'na'
  reject_count: number
  revision_count: number
  last_reject_reason: string
  note: string
  updated_by: string
  updated_at: string | null
  traffic_light: TrafficLight
  available_actions: MilestoneAction[]
  can_edit_planned_date: boolean
  can_edit: boolean
}

export type QualityPathField =
  | 'pre_sample_path'
  | 'lab_test_report_path'
  | 'inspection_report_path'

export interface OrderAlertItem {
  id: number
  order_item_id: number
  alert_type: string
  severity: 'red' | 'yellow'
  title: string
  description: string
  stage_key: string
  owner_role: string
  owner_name: string
  status: 'open' | 'closed'
  close_note: string
  closed_by: string
  closed_at: string | null
  created_at: string | null
  required_paths?: QualityPathField[]
  can_close?: boolean
  order?: {
    id: number
    department: string
    customer_name: string
    po_contract_no: string
    customer_sku: string
    product_code: string
    product_name: string
    base_delivery_date: string | null
    artwork_path?: string
    pre_sample_path?: string
    lab_test_report_path?: string
    inspection_report_path?: string
    requires_lab_test?: boolean
  }
}

export interface StagingItem {
  id: number
  order_item_id: number
  source_type: string
  source_label: string
  submitted_by: string
  summary: string
  merged_payload: Record<string, any>
  diff_fields: Record<string, { label: string; old: any; new: any }>
  status: 'pending' | 'approved' | 'rejected'
  reviewed_by: string
  reviewed_at: string | null
  review_note: string
  created_at: string | null
  order_summary?: {
    id: number
    po_contract_no: string
    department: string
    customer_name: string
    product_code: string
    customer_sku: string
  }
}

export interface AuditLogItem {
  id: number
  stage_key?: string
  actor_name: string
  actor_role: string
  source: string
  action: string
  field_name: string
  old_value: string
  new_value: string
  detail: string
  created_at: string | null
}

export interface OrderItem {
  id: number
  department: string
  customer_name: string
  supplier_id: number | null
  supplier_name: string
  factory_code: string
  contract_no: string
  po_contract_no: string
  customer_po: string
  merchandiser_name: string
  sales_owner: string
  order_date: string | null
  product_code: string
  line_no?: number
  customer_sku: string
  product_name: string
  spec_text: string
  image_url: string
  packaging: string
  inner_box: string
  pcs_per_ctn: number | null
  order_qty: number
  cartons: number | null
  unit_gw: number | null
  total_gw: number | null
  unit_cbm: number | null
  total_cbm: number | null
  shipping_sample_qty: number | null
  currency: string
  payment_term: string
  port_of_loading: string
  remarks: string
  etd: string | null
  initial_etd?: string | null
  etd_change_count?: number
  sales_delivery_date: string | null
  factory_delivery_date: string | null
  artwork_plan_date: string | null
  artwork_path: string
  base_delivery_date: string | null
  base_date_source: 'ETD' | '工厂交期'
  days_to_base: number | null
  pre_contract_audit_result: string
  pre_sample_path: string
  requires_lab_test: boolean
  lab_test_items: string
  lab_test_result: string
  lab_test_report_path: string
  is_special_concession: boolean
  inspection_status: 'pending' | 'passed' | 'failed'
  inspection_report_path: string
  qc_notes: string
  shipment_no: string
  payment_date: string | null
  invoice_status: string
  factory_payment_type: 'cod' | 'monthly' | 'deposit_balance'
  factory_payment_type_label: string
  factory_payment_credit_days: number | null
  warehouse_in_date: string | null
  factory_payment_due_date: string | null
  factory_deposit_paid: boolean
  factory_deposit_date: string | null
  factory_deposit_amount: number | null
  factory_invoice_amount: number | null
  factory_payment_status: 'unscheduled' | 'planned' | 'paid'
  factory_payment_planned_date: string | null
  factory_payment_date: string | null
  factory_payment_note: string
  factory_payment_archived: boolean
  schedule_rule_hint?: string
  factory_payment_light: TrafficLight
  can_edit_factory_payment?: boolean
  is_archived: boolean
  archived_at: string | null
  can_archive?: boolean
  urgency_group: 'urgent' | 'upcoming' | 'normal' | 'archived'
  progress_pct: number
  my_todo_count: number
  my_todo_stages: string[]
  price_visible: boolean
  unit_price: number | null
  total_amount: number | null
  milestones: MilestoneItem[]
  open_alerts: OrderAlertItem[]
  all_alerts?: OrderAlertItem[]
  pending_stagings: StagingItem[]
  audit_logs?: AuditLogItem[]
  red_count: number
  yellow_count: number
}

export interface BoardKpis {
  total_active: number
  red_orders: number
  open_red_alerts: number
  special_concession: number
  pending_stagings: number
  unsigned_contracts: number
}

export interface StageConfig {
  key: string
  name: string
  enabled: boolean
  anchor: 'etd' | 'order_date'
  offset_days: number
  owner_role: string
  owner_default?: string
  sort_order: number
}

export interface CustomerTemplate {
  id: number
  customer_code: string
  display_name: string
  description: string
  is_default: boolean
  stages_config: StageConfig[]
  updated_by: string
  updated_at: string | null
}

export interface FactoryPaymentSummary {
  total_count: number
  active_count: number
  archived_count: number
  payment_archived_count: number
  overdue_count: number
  planned_count: number
  due_soon_count: number
  unscheduled_count: number
  paid_count: number
  cod_count: number
  monthly_count: number
  deposit_balance_count: number
  anomaly_count?: number
  price_visible: boolean
  paid_amount: number | null
  unpaid_amount: number | null
  overdue_amount: number | null
}

export interface FactoryPaymentLedgerItem {
  id: number
  department: string
  customer_name: string
  supplier_name: string
  factory_code: string
  contract_no: string
  po_contract_no: string
  line_no: number
  product_code: string
  customer_sku: string
  product_name: string
  merchandiser_name: string
  order_qty: number
  currency: string
  payment_term: string
  price_visible: boolean
  total_amount: number | null
  base_delivery_date: string | null
  factory_delivery_date: string | null
  shipping_docs_done: boolean
  shipping_docs_date: string | null
  is_archived: boolean
  factory_payment_type: 'cod' | 'monthly' | 'deposit_balance'
  factory_payment_type_label: string
  factory_payment_credit_days: number | null
  warehouse_in_date: string | null
  factory_payment_due_date: string | null
  factory_deposit_paid: boolean
  factory_deposit_date: string | null
  factory_deposit_amount: number | null
  factory_invoice_amount: number | null
  factory_payment_status: 'unscheduled' | 'planned' | 'paid'
  factory_payment_planned_date: string | null
  factory_payment_date: string | null
  factory_payment_note: string
  factory_payment_archived: boolean
  schedule_rule_hint?: string
  factory_payment_light: TrafficLight
  is_overdue: boolean
  can_edit_factory_payment: boolean
}
