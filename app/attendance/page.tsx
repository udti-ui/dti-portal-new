'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BrowserMultiFormatReader } from '@zxing/browser';
import QRCode from 'qrcode';
import { ArrowDown, ArrowUp, CheckCircle2, Eye, EyeOff, ScanLine, Search, UserRound, X } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { writeAuditLog, writeAuditLogAndWait } from '../../lib/auditLog';
import { isAttendanceBusinessHours } from '../../lib/attendanceHours';
import { getClassAvailabilityOptions } from '../../lib/studentData';
import { buildStudentTelegramMessage, sendTelegramNotification } from '../../lib/telegram';
import SupervisorChatManagement from '../components/SupervisorChatManagement';
import AnnouncementPanel from '../components/AnnouncementPanel';
import CourseMaterialsPanel from '../components/CourseMaterialsPanel';
import DegreeFourStudentManagement from '../components/DegreeFourStudentManagement';
import SupportStaffManagement from '../components/SupportStaffManagement';
import StudentIdChangeLockSettings from '../components/StudentIdChangeLockSettings';
import ExamStaffManagement from '../components/ExamStaffManagement';
import ExamDistributionManagement from '../components/ExamDistributionManagement';

type StudentRow = {
  id?: number | string;
  'الرقم الجامعي'?: string | number;
  'كلمة السر'?: string;
  'اسم الطالب'?: string;
  'اسم الاب'?: string;
  'الكنية'?: string;
  'القسم'?: string;
  'رقم الهاتف'?: string;
  'نوع التسجيل'?: string;
  'ملاحظة'?: string;
  'البريد الإلكتروني'?: string;
  'الفئة'?: string;
  'تاريخ_تغيير_الفئة'?: string | null;
  'تاريخ الإنشاء'?: string | null;
  'السنه الدراسية'?: string | number;
  'telegram_chat_id'?: string | number | null;
  'telegram_notifications_enabled'?: boolean | string;
  avatar_url?: string | null;
  class?: string;
  year?: string;
  password?: string;
  name?: string;
  student_id?: string | number;
  studentId?: string | number;
  ['الرقم']?: string | number;
};
type StudentWarningTarget = {
  type: 'student' | 'class';
  studentId?: string;
  studentName?: string;
  className: string;
  year: string;
};

type SupervisorStudentGrade = {
  subject: string;
  teacher: string;
  component: string;
  score: number | string;
  maxScore: number | string;
  updatedAt?: string;
};

type AttendanceStatus = 'pending' | 'present' | 'absent';
type AbsenceReason = 'غياب مبرر' | 'غياب غير مبرر';
type SupervisorFeature = 'attendance' | 'admin' | 'supervisors' | 'logs' | 'students' | 'create_student' | 'profile' | 'teacher_accounts' | 'teacher_management' | 'class_schedule' | 'feedback' | 'chat' | 'chat_support' | 'announcements' | 'course_lectures' | 'degree4_students' | 'support_tickets' | 'exam_staff' | 'exam_distributions';
type StudentFeedback = {
  id: string;
  kind: 'complaint' | 'suggestion';
  category: string;
  details: string;
  student_id: string;
  student_name: string;
  created_at: string;
};
type AdminRecord = Record<string, unknown>;
type AcademicTeacher = { id: string; teacher_name: string; is_active: boolean; login_username?: string | null };
type AcademicTeacherGrade = {
  id: string;
  studentId: string;
  studentName: string;
  subject: string;
  component: string;
  score: number | string;
  maxScore: number | string;
  updatedAt: string;
};
type AcademicSubject = { id: string; name: string; student_year: string; teacher_id: string };
type AcademicStudent = { id: string; name: string; year: string; className: string };
type AcademicStudentSubjectStatus = {
  student_id: string;
  subject_id: string;
  status: 'حامل' | 'مرفع';
  has_previous_coursework: boolean;
  previous_coursework_score: number | string | null;
  updated_at: string;
};
type AcademicClass = { id: string; name: string; student_year: string; capacity: number | null };
type AcademicScheduleItem = {
  id: string;
  day: string;
  start_time: string;
  end_time: string;
  subject: string;
  type: string;
  location: string;
  group_name: string | null;
  student_year: string | null;
  teacher_id: string | null;
};

type AttendanceEntry = {
  id: string;
  name: string;
  status: AttendanceStatus;
  timestamp: string | null;
  year: string;
  absenceReason?: AbsenceReason | '';
  saved?: boolean;
};

type PendingAttendanceJob = {
  type: 'attendance' | 'warning' | 'delete' | 'delete_warning';
  student: StudentRow;
  course: string;
  classValue: string;
  status: AttendanceStatus;
  absenceReason?: AbsenceReason | '';
  supervisor: string;
  queuedAt: string;
  attendanceDate?: string;
  sessionId?: string;
};

let pendingAttendanceFlushInProgress = false;

const normalizeAbsenceReason = (value?: string | null): AbsenceReason => {
  const reason = normalizeText(value).trim();
  return reason === 'غياب غير مبرر' ? 'غياب غير مبرر' : 'غياب مبرر';
};

type RecentAttendanceSession = {
  id: string;
  course: string;
  classValue: string;
  supervisor: string;
  startedAt: string;
  endedAt: string;
  studentYear: string;
  status: string;
  sessionDate: string;
  isPaperImport: boolean;
};

type AttendanceSessionDetailRecord = {
  studentId: string;
  studentName: string;
  status: string;
  time: string;
  absenceReason: string;
};

const tableCandidates = {
  students: ['students'],
  attendance: ['الحضور'],
  warnings: ['الإنذارات'],
  sessions: [encodeURIComponent('جلسات الحضور')],
  supervisorWarnings: ['إنذارات المشرفين'],
};

const yearOptions = ['أولى', 'ثانية'];
const scheduleDayOptions = ['الأحد', 'الأثنين', 'الثلاثاء', 'الأربعاء', 'الخميس'];
const allowedStudentClasses = ['أ', 'ب', 'ج', 'د'];
const allowedStudentYears = ['أولى', 'ثانية'];
const defaultStudentSection = 'تعويضات أسنان';
const pendingAttendanceStorageKey = 'udti-pending-attendance-jobs';
const studentCacheStorageKey = 'udti-attendance-student-cache';
const activeAttendanceSnapshotKey = 'udti-active-attendance-snapshot';
const supervisorSessionStorageKey = 'udti-supervisor-session';
const rememberedSupervisorUsernameKey = 'udti-remembered-supervisor-username';
const rememberedSupervisorPasswordKey = 'udti-remembered-supervisor-password';

type StoredSupervisorSession = {
  username: string;
  degree: string;
  features: SupervisorFeature[];
  selectedFeature?: SupervisorFeature | null;
  accountType?: 'supervisor' | 'support_student';
};

const normalizeText = (value: unknown) => {
  if (value === null || value === undefined || value === '') return 'غير متوفر';
  return String(value).trim();
};

const getLocalDate = (date = new Date()) => [
  date.getFullYear(),
  String(date.getMonth() + 1).padStart(2, '0'),
  String(date.getDate()).padStart(2, '0'),
].join('-');

const auditUserTypeLabels: Record<string, string> = {
  student: 'طالب',
  teacher: 'مدرس',
  supervisor: 'مشرف',
  support_supervisor: 'الدعم الفني (مشرف درجة رابعة)',
  system: 'النظام',
};

const auditActionLabels: Record<string, string> = {
  student_login: 'تسجيل دخول الطالب',
  student_logout: 'تسجيل خروج الطالب',
  student_account_updated: 'تعديل حساب الطالب',
  student_avatar_updated: 'تغيير الصورة الشخصية',
  student_password_reset: 'استعادة كلمة مرور الطالب',
  student_telegram_preference_updated: 'تعديل إعدادات تنبيهات التليجرام',
  student_telegram_linked: 'ربط حساب التليجرام',
  student_skills_updated: 'تحديث مهارات الطالب',
  student_class_changed: 'تغيير فئة الطالب',
  student_id_changed: 'تغيير الرقم الجامعي',
  student_tab_opened: 'فتح صفحة الطالب',
  student_created_by_supervisor: 'إنشاء حساب طالب',
  student_created_by_degree4_supervisor: 'إنشاء حساب طالب - قسم الدعم',
  student_updated_by_supervisor: 'تعديل بيانات طالب',
  student_updated_by_degree4_supervisor: 'تعديل حساب طالب - قسم الدعم',
  degree4_student_search: 'بحث قسم الدعم عن طالب',
  degree4_student_selected: 'فتح ملف طالب من البحث',
  degree4_student_creation_opened: 'فتح نموذج إنشاء حساب طالب - قسم الدعم',
  degree4_student_id_checked: 'التحقق من الرقم الجامعي - قسم الدعم',
  degree4_available_classes_viewed: 'عرض الفئات المتاحة - قسم الدعم',
  degree4_created_accounts_viewed: 'عرض حسابات أنشأها قسم الدعم',
  degree4_created_student_opened: 'عرض بيانات حساب أنشأه قسم الدعم',
  student_grades_viewed_by_supervisor: 'عرض نتائج طالب',
  degree4_support_tickets_viewed: 'عرض تذاكر قسم الدعم',
  supervisor_login_failed: 'محاولة تسجيل دخول مشرف غير ناجحة',
  supervisor_button_clicked: 'ضغط زر في لوحة المشرف',
  degree4_created_student_deleted: 'حذف حساب طالب - قسم الدعم',
  student_account_deleted_by_supervisor: 'حذف حساب طالب',
  degree4_student_update_requested: 'طلب تعديل بيانات طالب',
  degree4_support_ticket_created: 'رفع تذكرة للإدارة العليا',
  degree4_support_ticket_reviewed: 'مراجعة تذكرة قسم الدعم',
  student_chat_support_login: 'تسجيل دخول موظف دعم الدردشة',
  student_chat_support_login_failed: 'محاولة دخول دعم دردشة غير ناجحة',
  student_chat_support_granted: 'منح صلاحية دعم الدردشة',
  student_chat_support_revoked: 'سحب صلاحية دعم الدردشة',
  student_chat_muted_24h: 'كتم طالب 24 ساعة في الدردشة',
  student_chat_support_viewed: 'عرض موظف الدعم دردشة الطلاب',
  student_chat_support_profile_viewed: 'عرض موظف الدعم بيانات طالب من الدردشة',
  student_first_login_password_changed: 'تغيير كلمة المرور عند أول دخول',
  teacher_login: 'تسجيل دخول المدرس',
  teacher_logout: 'تسجيل خروج المدرس',
  teacher_grade_saved: 'إدخال علامة لطالب',
  teacher_grade_updated: 'تعديل علامة طالب',
  teacher_grades_imported: 'استيراد علامات من Excel',
  teacher_grade_import_failed: 'فشل استيراد ملف العلامات',
  teacher_grade_deleted: 'حذف علامة طالب',
  teacher_grades_deleted: 'حذف مجموعة علامات',
  teacher_grade_register_downloaded: 'تنزيل الرصد النهائي',
  teacher_grade_template_downloaded: 'تنزيل قالب العلامات',
  teacher_alert_created: 'إضافة تنبيه لطالب',
  teacher_alert_deleted: 'حذف تنبيه طالب',
  teacher_account_created: 'إنشاء حساب مدرس',
  teacher_account_updated: 'تعديل حساب مدرس',
  supervisor_login: 'تسجيل دخول المشرف',
  supervisor_logout: 'تسجيل خروج المشرف',
  supervisor_password_changed: 'تغيير كلمة مرور المشرف',
  supervisor_created: 'إنشاء حساب مشرف',
  supervisor_updated: 'تعديل حساب مشرف',
  supervisor_deleted: 'حذف حساب مشرف',
  attendance_session_started: 'بدء جلسة حضور',
  attendance_session_saved: 'حفظ جلسة الحضور',
  attendance_session_deleted: 'حذف جلسة حضور كاملة',
  attendance_status_selected: 'تحديد حالة حضور طالب',
  attendance_updated: 'تعديل سجل حضور',
  attendance_deleted: 'حذف سجل حضور',
  warning_to_attendance: 'تحويل إنذار إلى حضور',
  attendance_to_warning: 'تحويل حضور إلى إنذار',
  warning_updated: 'تعديل إنذار',
  warning_deleted: 'حذف إنذار',
  supervisor_warning_created: 'إضافة إنذار لمشرف',
};

const getAuditActionLabel = (action: string) => auditActionLabels[action]
  ?? action.replace(/^academic_/, 'إدارة أكاديمية: ').replaceAll('_', ' ');

const normalizeSupervisorDegree = (value: unknown) => {
  const text = normalizeText(value).replace(/\s+/g, '').toLowerCase();
  const compact = text.replace(/الدرجة|درجة|درجه/g, '');
  const normalized = compact.replace(/[\-_]/g, '');

  if (['exam', 'examstaff', 'exams', 'examemployee', 'امتحانات', 'امتحان', 'موظفامتحانات'].some((item) => normalized.includes(item))) return 'exam';

  if (['1', '١', 'one', 'first', 'اولى', 'الأولى', '1st', 'moderator', 'مودرييتور', 'monitor', 'مراقب', 'المودرييتور'].some((item) => normalized.includes(item))) return '1';
  if (['2', '٢', 'two', 'second', 'ثانية', 'الثانية', '2nd', 'supervisor', 'super', 'سوبر', 'سوبرفايزور', 'supervisor2', 'level2', 'فايزور', 'fayzor', 'fayzur', 'faizur'].some((item) => normalized.includes(item))) return '2';
  if (['3', '٣', 'three', 'third', 'ثالثة', 'الثالثة', '3rd', 'level3', 'supervisor3', 'senior', 'قائد', 'رئيس', 'adminlevel'].some((item) => normalized.includes(item))) return '3';
  if (['4', '٤', 'four', 'fourth', 'رابعة', 'الرابعة', '4th', 'level4', 'supervisor4'].some((item) => normalized.includes(item))) return '4';

  if (/^\d$/.test(normalized)) return normalized;
  return normalized || text;
};

const resolveSupervisorDegreeFromRow = (row: Record<string, unknown>) => {
  const directCandidates = [
    row['الدرجة'],
    row.degree,
    row['degree'],
    row['درجه'],
    row['rank'],
    row['role'],
    row['level'],
  ];

  for (const candidate of directCandidates) {
    const normalized = normalizeSupervisorDegree(candidate);
    if (['1', '2', '3', '4', 'exam'].includes(normalized)) return normalized;
  }

  for (const [key, value] of Object.entries(row)) {
    const lowerKey = String(key).toLowerCase();
    if (!/(درجة|degree|rank|level|role)/i.test(lowerKey) && !/(1|2|3|4|اولى|ثانية|ثالثة|رابعة|moderator|supervisor|فايزور|سوبر|مراقب)/i.test(String(value ?? ''))) {
      continue;
    }

    const parsed = normalizeSupervisorDegree(value);
    if (['1', '2', '3', '4', 'exam'].includes(parsed)) return parsed;
  }

  return '3';
};

const getSupervisorDegreeLabel = (degree: string) => {
  const normalized = normalizeSupervisorDegree(degree);
  if (normalizeText(degree).toLowerCase() === 'support') return 'قسم الدعم';
  if (normalized === 'exam') return 'موظف الامتحانات';
  if (normalized === '1' || ['moderator', 'مودرييتور', 'monitor', 'مراقب'].includes(normalizeText(degree).replace(/\s+/g, '').toLowerCase())) return 'مودرييتور';
  if (normalized === '2' || ['supervisor', 'super', 'سوبر', 'سوبرفايزور'].includes(normalizeText(degree).replace(/\s+/g, '').toLowerCase())) return 'سوبر فيزور';
  if (normalized === '3' || ['fayzor', 'fayzur', 'فايزور', 'faizur'].includes(normalizeText(degree).replace(/\s+/g, '').toLowerCase())) return 'فايزور';
  if (normalized === '4') return 'مشرف درجة رابعة';
  return 'مشرف';
};

const normalizeSupervisorValue = (value: unknown) => {
  return normalizeText(value).replace(/\s+/g, '').toLowerCase();
};

const getSupervisorDegree = (row: Record<string, unknown>) => {
  return resolveSupervisorDegreeFromRow(row);
};

const getSupervisorFeatures = (degree: string): SupervisorFeature[] => {
  const normalizedDegree = normalizeSupervisorDegree(degree);
  const lowerDegree = normalizeText(degree).replace(/\s+/g, '').toLowerCase();

  if (normalizedDegree === '1' || ['moderator', 'مودرييتور', 'monitor', 'مراقب', 'المودرييتور'].includes(lowerDegree)) {
    return ['admin', 'attendance', 'supervisors', 'logs', 'students', 'create_student', 'profile', 'teacher_accounts', 'teacher_management', 'class_schedule', 'feedback', 'chat', 'chat_support', 'announcements', 'course_lectures', 'support_tickets', 'exam_distributions'];
  }

  if (normalizedDegree === 'exam') return ['exam_staff', 'profile'];

  if (normalizedDegree === '2' || ['supervisor', 'سوبر', 'سوبرفايزور', 'super', 'supervisor2', 'fayzor', 'fayzur', 'فايزور', 'faizur'].includes(lowerDegree)) {
    return ['attendance', 'profile'];
  }

  if (['3'].includes(normalizedDegree)) {
    return ['attendance', 'profile'];
  }

  if (normalizedDegree === '4') return ['attendance', 'profile', 'degree4_students'];

  return [];
};

const getAdminRecordValue = (row: AdminRecord, keys: string[]) => {
  for (const key of keys) {
    if (row[key] !== undefined && row[key] !== null && row[key] !== '') return row[key];
  }
  return '';
};

const getFullStudentName = (row: AdminRecord | StudentRow) => {
  const firstName = String(row['اسم الطالب'] ?? '').trim();
  const fatherName = String(row['اسم الاب'] ?? '').trim();
  const familyName = String(row['الكنية'] ?? '').trim();
  return [firstName, fatherName, familyName].filter(Boolean).join(' ') || 'غير محدد';
};

const getStudentDisplayName = (student: StudentRow) => {
  const firstName = String(student['اسم الطالب'] ?? student.name ?? '').trim();
  const fatherName = String(student['اسم الاب'] ?? '').trim();
  const familyName = String(student['الكنية'] ?? '').trim();
  return [firstName, fatherName, familyName].filter(Boolean).join(' ') || 'غير محدد';
};

const adminIdCandidates = ['warnig_id', 'warning_id', 'warningId', 'warnigId', 'attendance_id', 'id'];

const getAdminRecordId = (row: AdminRecord) => {
  const key = adminIdCandidates.find((candidate) => row[candidate] !== undefined && row[candidate] !== null && row[candidate] !== '');
  return key ? String(row[key]).trim() : '';
};

const getAdminRecordDate = (row: AdminRecord) => String(getAdminRecordValue(row, ['التاريخ', 'started_at', 'created_at', 'date']) || '');

const getAdminRecordCourse = (row: AdminRecord) => {
  const directCourse = String(getAdminRecordValue(row, ['المادة', 'course', 'subject']) || '').trim();
  if (directCourse) return directCourse;
  const reason = String(getAdminRecordValue(row, ['السبب', 'التفاصيل']) || '');
  return reason.match(/مادة\s+(.+)$/)?.[1]?.trim() || '';
};

const isDatabaseTableMissing = (error: { code?: string; message?: string } | null | undefined) => {
  const message = String(error?.message || '').toLowerCase();
  return error?.code === 'PGRST205' || message.includes('does not exist') || message.includes('relation') || message.includes('not found');
};

const loadAdminRecords = async () => {
  const [attendanceResult, warningsResult, supervisorsResult, supervisorWarningsResult] = await Promise.all([
    supabase.from('الحضور').select('*'),
    supabase.from('الإنذارات').select('*'),
    supabase.from('المشرفين').select('*'),
    supabase.from(tableCandidates.supervisorWarnings[0]).select('*'),
  ]);

  if (attendanceResult.error && !isDatabaseTableMissing(attendanceResult.error)) throw attendanceResult.error;
  if (warningsResult.error && !isDatabaseTableMissing(warningsResult.error)) throw warningsResult.error;

  const relatedRecords = [
    ...(Array.isArray(attendanceResult.data) ? attendanceResult.data as AdminRecord[] : []),
    ...(Array.isArray(warningsResult.data) ? warningsResult.data as AdminRecord[] : []),
  ];
  const studentIds = [...new Set(relatedRecords
    .map((record) => String(getAdminRecordValue(record, ['الرقم الجامعي', 'student_id', 'studentId'])).trim())
    .filter(Boolean))];
  const studentRows: AdminRecord[] = [];
  for (let offset = 0; offset < studentIds.length; offset += 300) {
    const { data, error } = await supabase.from('students')
      .select('"الرقم الجامعي", "اسم الطالب", "اسم الاب", "الكنية", "السنه الدراسية", "الفئة"')
      .in('الرقم الجامعي', studentIds.slice(offset, offset + 300))
      .range(0, 299);
    if (error) throw error;
    studentRows.push(...(data ?? []) as AdminRecord[]);
  }

  const studentNames: Record<string, string> = {};
  const studentYears: Record<string, string> = {};
  const studentClasses: Record<string, string> = {};
  studentRows.forEach((student) => {
    const studentId = String(getAdminRecordValue(student, ['الرقم الجامعي', 'student_id', 'studentId', 'id'])).trim();
    if (studentId) studentNames[studentId] = getFullStudentName(student);
    if (studentId) studentYears[studentId] = String(getAdminRecordValue(student, ['السنه الدراسية', 'year']) || '').trim();
    if (studentId) studentClasses[studentId] = String(getAdminRecordValue(student, ['الفئة', 'class', 'class_name']) || '').trim();
  });
  return {
    attendance: Array.isArray(attendanceResult.data) ? attendanceResult.data as AdminRecord[] : [],
    warnings: Array.isArray(warningsResult.data) ? warningsResult.data as AdminRecord[] : [],
    studentNames,
    studentYears,
    studentClasses,
    supervisors: !supervisorsResult.error && Array.isArray(supervisorsResult.data)
      ? supervisorsResult.data as AdminRecord[]
      : [],
    supervisorWarnings: !supervisorWarningsResult.error && Array.isArray(supervisorWarningsResult.data)
      ? supervisorWarningsResult.data as AdminRecord[]
      : [],
    auditLogs: [],
  };
};

const loadAuditLogs = async (username: string, password: string, studentId = '', offset = 0) => {
  const response = await fetch('/api/audit-log', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mode: 'read',
      username,
      password,
      studentId,
      offset,
    }),
  });
  const result = await response.json() as { success?: boolean; error?: string; logs?: AdminRecord[]; nextOffset?: number | null };
  if (!response.ok || !result.success) {
    const errorMessages: Record<string, string> = {
      'audit-service-not-configured': 'خدمة السجلات غير مهيأة؛ تحقق من SUPABASE_SERVICE_ROLE_KEY.',
      'supervisor-credentials-invalid': 'تعذر التحقق من حساب المشرف.',
      'audit-access-denied': 'عرض السجلات متاح لمشرف الدرجة الأولى فقط.',
      'audit-log-read-failed': 'تعذر قراءة سجلات النظام. تحقق من تشغيل supabase-audit-log.sql.',
      'invalid-student-id': 'أدخل رقمًا جامعيًا صحيحًا.',
    };
    throw new Error(errorMessages[result.error ?? ''] ?? 'تعذر تحميل سجلات النظام.');
  }
  return { logs: result.logs ?? [], nextOffset: result.nextOffset ?? null };
};

const insertAdminAttendance = async (warning: AdminRecord, supervisor: string) => {
  const attendanceDate = new Date().toISOString().split('T')[0];
  const payload = {
    'الرقم الجامعي': getAdminRecordValue(warning, ['الرقم الجامعي', 'student_id', 'studentId']),
    'اسم الطالب': getAdminRecordValue(warning, ['اسم الطالب', 'student_name', 'name']),
    'المادة': getAdminRecordCourse(warning),
    'الفئة': getAdminRecordValue(warning, ['الفئة', 'class', 'class_name']),
    'الحالة': 'حاضر',
    'التاريخ': attendanceDate,
    'الوقت': new Date().toLocaleTimeString('en-GB', { hour12: false }),
    'المشرف': supervisor || 'مشرف الدرجة الأولى',
  };

  const existing = await supabase.from('الحضور')
    .select('*')
    .eq('الرقم الجامعي', payload['الرقم الجامعي'])
    .eq('المادة', payload['المادة'])
    .eq('الفئة', payload['الفئة'])
    .eq('التاريخ', attendanceDate);
  if (!existing.error && (existing.data ?? []).some((row) => {
    const record = row as AdminRecord;
    return String(getAdminRecordValue(record, ['الحالة', 'status'])) === 'حاضر';
  })) return { success: true };
  if (existing.error) {
    console.warn('[attendance][admin] existing attendance lookup failed; insert will still be attempted', {
      studentId: payload['الرقم الجامعي'],
      course: payload['المادة'],
      error: existing.error.message,
    });
  }

  const firstAttempt = await supabase.from('الحضور').insert([payload]);
  if (!firstAttempt.error) return { success: true };
  return { success: false, error: firstAttempt.error.message };
};

const deleteAdminWarning = async (warning: AdminRecord) => {
  const warningId = getAdminRecordId(warning);
  if (!warningId) return { success: false, error: 'لا يوجد معرف للإنذار' };
  const idKey = adminIdCandidates.find((candidate) => String(warning[candidate] ?? '') === warningId) ?? 'warnig_id';
  const { error } = await supabase.from('الإنذارات').delete().eq(idKey, warningId);
  return error ? { success: false, error: error.message } : { success: true };
};

const deleteAdminAttendance = async (record: AdminRecord) => {
  const recordId = getAdminRecordId(record);
  if (!recordId) return { success: false, error: 'لا يوجد معرف لسجل الحضور' };
  const idKey = adminIdCandidates.find((candidate) => String(record[candidate] ?? '') === recordId) ?? 'id';
  const { error } = await supabase.from('الحضور').delete().eq(idKey, recordId);
  return error ? { success: false, error: error.message } : { success: true };
};

const updateAdminAttendance = async (record: AdminRecord, status: 'حاضر' | 'غائب', absenceDetails = '') => {
  const recordId = getAdminRecordId(record);
  if (!recordId) return { success: false, error: 'لا يوجد معرف لسجل الحضور' };
  const idKey = adminIdCandidates.find((candidate) => String(record[candidate] ?? '') === recordId) ?? 'id';
  const updates: AdminRecord = {};
  updates['الحالة'] = status;
  if (record['تفاصيل الغياب'] !== undefined) updates['تفاصيل الغياب'] = absenceDetails;
  else if (record['التفاصيل'] !== undefined) updates['التفاصيل'] = absenceDetails;
  else if (record['ملاحظة'] !== undefined) updates['ملاحظة'] = absenceDetails;
  if (status === 'غائب' && record['تفاصيل الغياب'] === undefined && record['التفاصيل'] === undefined && record['ملاحظة'] === undefined) {
    updates['تفاصيل الغياب'] = absenceDetails;
  }
  if (!Object.keys(updates).length) return { success: false, error: 'جدول الحضور لا يحتوي حقول تعديل الحالة' };

  const { error } = await supabase.from('الحضور').update(updates).eq(idKey, recordId);
  return error ? { success: false, error: error.message } : { success: true };
};

const supervisorIdCandidates = ['id', 'supervisor_id', 'معرف المشرف', 'رقم المشرف'];

const getSupervisorRecordId = (row: AdminRecord) => {
  const key = supervisorIdCandidates.find((candidate) => row[candidate] !== undefined && row[candidate] !== null && row[candidate] !== '');
  return key ? String(row[key]).trim() : '';
};

const getSupervisorFieldKey = (row: AdminRecord, kind: 'username' | 'password' | 'degree') => {
  const candidates = kind === 'username'
    ? ['اسم المستخدم', 'username', 'اسم_المستخدم', 'user_name']
    : kind === 'password'
      ? ['كلمة المرور', 'password', 'كلمة_المرور', 'pass']
      : ['الدرجة', 'degree', 'درجه', 'rank'];
  return candidates.find((candidate) => candidate in row) ?? candidates[0];
};

const createSupervisorRecord = async (username: string, password: string, degree: string) => {
  const { error } = await supabase.from('المشرفين').insert([{
    'اسم المستخدم': username,
    'كلمة المرور': password,
    'الدرجة': degree,
  }]);
  return error ? { success: false, error: error.message } : { success: true };
};

const updateSupervisorRecord = async (row: AdminRecord, values: { username: string; password: string; degree: string }) => {
  const id = getSupervisorRecordId(row);
  if (!id) return { success: false, error: 'لا يوجد معرف لهذا المشرف' };
  const updates: AdminRecord = {
    [getSupervisorFieldKey(row, 'username')]: values.username,
    [getSupervisorFieldKey(row, 'degree')]: values.degree,
  };
  if (values.password.trim()) updates[getSupervisorFieldKey(row, 'password')] = values.password;
  const idKey = supervisorIdCandidates.find((candidate) => String(row[candidate] ?? '') === id) ?? 'id';
  const { error } = await supabase.from('المشرفين').update(updates).eq(idKey, id);
  return error ? { success: false, error: error.message } : { success: true };
};

const deleteSupervisorRecord = async (row: AdminRecord) => {
  const id = getSupervisorRecordId(row);
  if (!id) return { success: false, error: 'لا يوجد معرف لهذا المشرف' };
  const idKey = supervisorIdCandidates.find((candidate) => String(row[candidate] ?? '') === id) ?? 'id';
  const { error } = await supabase.from('المشرفين').delete().eq(idKey, id);
  return error ? { success: false, error: error.message } : { success: true };
};

const getSupervisorCredentials = (row: Record<string, unknown>) => {
  const values = Object.values(row)
    .filter((item) => item !== null && item !== undefined && String(item).trim() !== '')
    .map((item) => String(item).trim());

  const namedUsername = row['اسم المستخدم'] ?? row.username ?? row['username'] ?? row['اسم_المستخدم'] ?? row['user_name'] ?? '';
  const namedPassword = row['كلمة المرور'] ?? row.password ?? row['password'] ?? row['كلمة_المرور'] ?? row['pass'] ?? '';
  const namedDegree = row['الدرجة'] ?? row.degree ?? row['degree'] ?? row['درجه'] ?? row['rank'] ?? '';

  return {
    username: String(namedUsername || values[0] || ''),
    password: String(namedPassword || values[1] || ''),
    degree: String(namedDegree || values[2] || ''),
  };
};

const normalizeClassValue = (value: unknown) => {
  const text = normalizeText(value).toLowerCase().replace(/[_\-\s]/g, '');
  const cleaned = text.replace(/فئة|class/g, '').trim();
  return cleaned || 'غير محدد';
};

const getSupabaseErrorText = (error: unknown) => {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return 'خطأ غير معروف في قاعدة البيانات';
  }
};

const teacherAccountErrorText = (code: string) => ({
  'teacher-portal-server-key-missing': 'يجب إعداد مفتاح الخادم SUPABASE_SERVICE_ROLE_KEY أولاً.',
  'supervisor-credentials-required': 'سجّل الخروج ثم ادخل مجددًا بحساب مشرف الدرجة الأولى.',
  'supervisor-credentials-invalid': 'تعذر التحقق من حساب المشرف. أعد تسجيل الدخول.',
  'teacher-accounts-load-failed': 'تعذر تحميل المدرسين. تأكد من تشغيل ملف supabase-teacher-portal.sql.',
  'invalid-teacher-account': 'اسم المستخدم يجب أن يكون 3 محارف على الأقل وكلمة المرور 8 محارف على الأقل.',
  'teacher-account-save-failed': 'تعذر حفظ الحساب؛ ربما اسم المستخدم مستخدم من مدرس آخر.',
  'teacher-not-found': 'المدرس المحدد لم يعد موجودًا. حدّث القائمة ثم أعد المحاولة.',
}[code] ?? 'حدث خطأ أثناء إدارة حساب المدرس.');

const isDuplicateStudentIdError = (error: unknown) => {
  if (!error || typeof error !== 'object') return false;

  const status = 'status' in error ? Number((error as { status?: number }).status) : undefined;
  const code = 'code' in error ? String((error as { code?: string }).code ?? '') : '';
  const message = 'message' in error ? String((error as { message?: string }).message ?? '').toLowerCase() : '';

  return status === 409 || code === '23505' || message.includes('duplicate') || message.includes('already exists');
};

const studentAccountErrorText = (code: string) => ({
  'student-account-service-not-configured': 'يجب إعداد SUPABASE_SERVICE_ROLE_KEY في بيئة الخادم أولاً.',
  'supervisor-credentials-required': 'انتهت صلاحية جلسة المشرف؛ سجّل الدخول مجددًا.',
  'supervisor-credentials-invalid': 'تعذر التحقق من بيانات المشرف؛ سجّل الدخول مجددًا.',
  'first-degree-supervisor-required': 'إنشاء حساب الطالب متاح لمشرفي الدرجة الأولى فقط.',
  'required-student-fields-missing': 'أكمل الرقم الجامعي وكلمة السر والحقول المطلوبة.',
  'invalid-student-year': 'السنة الدراسية يجب أن تكون أولى أو ثانية.',
  'student-num-sequence-not-configured': 'يجب تشغيل supabase-student-account-num.sql في محرر SQL في Supabase لتفعيل الرقم التسلسلي للطلاب.',
  'student-account-save-failed': 'تعذر حفظ حساب الطالب.',
}[code] ?? 'تعذر إنشاء حساب الطالب؛ تحقق من البيانات وحاول مرة أخرى.');

const getStudentIdentifier = (student: StudentRow) => {
  const direct = [
    student['الرقم الجامعي'],
    student['الرقم'],
  ].find((value) => value !== undefined && value !== null && String(value).trim() !== '');

  if (direct !== undefined) return String(direct).trim();
  return '';
};

const normalizeStudentClassValue = (value: string) => {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  const normalized = raw.toLowerCase().replace(/\s+/g, '');
  if (['a', 'أ'].includes(normalized)) return 'أ';
  if (['b', 'ب'].includes(normalized)) return 'ب';
  if (['c', 'ج'].includes(normalized)) return 'ج';
  if (['d', 'د'].includes(normalized)) return 'د';
  return '';
};

const normalizeStudentYearValue = (value: string) => {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  const normalized = raw.toLowerCase().replace(/\s+/g, '');
  if (['1', '١'].includes(normalized) || normalized.includes('اولى') || normalized.includes('أولى') || normalized.includes('first')) return 'أولى';
  if (['2', '٢'].includes(normalized) || normalized.includes('ثانية') || normalized.includes('second')) return 'ثانية';
  return '';
};

const getStudentValidationError = (draft: Record<string, string>) => {
  const requiredFields = [
    'اسم الطالب',
    'اسم الاب',
    'الكنية',
    'رقم الهاتف',
    'البريد الإلكتروني',
  ] as const;

  for (const field of requiredFields) {
    const value = String(draft[field] ?? '').trim();
    if (!value) {
      return `الحقل ${field} مطلوب ولا يمكن تركه فارغاً`;
    }
  }

  const rawClassValue = String(draft['الفئة'] ?? '').trim();
  const classValue = normalizeStudentClassValue(rawClassValue);
  if (rawClassValue && rawClassValue !== 'بدون فئة' && (!classValue || rawClassValue.length > 80)) return 'اسم الفئة غير صالح';

  const yearValue = normalizeStudentYearValue(String(draft['السنه الدراسية'] ?? ''));
  if (!yearValue || !allowedStudentYears.includes(yearValue as typeof allowedStudentYears[number])) {
    return 'السنة الدراسية يجب أن تكون: أولى أو ثانية فقط';
  }

  if (!String(draft['القسم'] ?? '').trim()) {
    return 'القسم مطلوب ويجب أن يكون تلقائياً تعويضات أسنان';
  }

  return '';
};

const getClassOptionsForYear = (classes: AcademicClass[], loaded: boolean, year: string) => {
  if (!loaded) return allowedStudentClasses;
  return classes.filter((item) => item.student_year === year).map((item) => item.name);
};

const normalizeStudentDraftValues = (draft: Record<string, string>) => {
  const rawClassValue = String(draft['الفئة'] ?? '').trim();
  const normalized: Record<string, string> = {
    ...draft,
    'القسم': String(draft['القسم'] ?? defaultStudentSection).trim() || defaultStudentSection,
    'الفئة': rawClassValue === 'بدون فئة' ? '' : normalizeStudentClassValue(rawClassValue) || '',
    'السنه الدراسية': normalizeStudentYearValue(draft['السنه الدراسية'] ?? '') || '',
  };
  return normalized;
};

const buildStudentEditDraft = (student: StudentRow) => ({
  'الرقم الجامعي': String(getStudentIdentifier(student) || student['الرقم الجامعي'] || student['الرقم'] || ''),
  'كلمة السر': '',
  'اسم الطالب': String(student['اسم الطالب'] ?? student.name ?? ''),
  'اسم الاب': String(student['اسم الاب'] ?? ''),
  'الكنية': String(student['الكنية'] ?? ''),
  'القسم': String(student['القسم'] ?? ''),
  'الفئة': String(student['الفئة'] ?? ''),
  'السنه الدراسية': String(student['السنه الدراسية'] ?? student.year ?? ''),
  'رقم الهاتف': String(student['رقم الهاتف'] ?? ''),
  'البريد الإلكتروني': String(student['البريد الإلكتروني'] ?? ''),
  'نوع التسجيل': String(student['نوع التسجيل'] ?? ''),
  'ملاحظة': String(student['ملاحظة'] ?? ''),
});

const readPendingAttendanceJobs = (): PendingAttendanceJob[] => {
  if (typeof window === 'undefined') return [];

  try {
    const stored = window.localStorage.getItem(pendingAttendanceStorageKey);
    const jobs = stored ? JSON.parse(stored) : [];
    return Array.isArray(jobs) ? jobs : [];
  } catch {
    return [];
  }
};

const writePendingAttendanceJobs = (jobs: PendingAttendanceJob[]) => {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(pendingAttendanceStorageKey, JSON.stringify(jobs));
};

const getAttendanceJobKey = (job: PendingAttendanceJob) => [
  job.type,
  job.sessionId ?? '',
  getStudentIdentifier(job.student),
  normalizeText(job.course).trim(),
  normalizeClassValue(job.classValue),
  job.attendanceDate ?? job.queuedAt.slice(0, 10),
].join('|');

const enqueueAttendanceJobs = (jobs: PendingAttendanceJob[]) => {
  const uniqueJobs = new Map<string, PendingAttendanceJob>();
  [...readPendingAttendanceJobs(), ...jobs].forEach((job) => uniqueJobs.set(getAttendanceJobKey(job), job));
  writePendingAttendanceJobs([...uniqueJobs.values()]);
};

const getStudentCacheKey = (classValue: string, year: string) => `${studentCacheStorageKey}:${classValue}:${year}`;

const readCachedStudents = (classValue: string, year: string): StudentRow[] => {
  if (typeof window === 'undefined') return [];

  try {
    const stored = window.localStorage.getItem(getStudentCacheKey(classValue, year));
    const students = stored ? JSON.parse(stored) : [];
    return Array.isArray(students) ? students as StudentRow[] : [];
  } catch {
    return [];
  }
};

const writeCachedStudents = (classValue: string, year: string, students: StudentRow[]) => {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(getStudentCacheKey(classValue, year), JSON.stringify(students));
};

const getSessionKey = (course: string, classValue: string) => `${course.trim()}::${classValue.trim()}`;

const normalizeSessionRow = (row: Record<string, unknown>): RecentAttendanceSession | null => {
  const id = String(row['session_id'] ?? row['معرف الجلسة'] ?? row['id'] ?? '').trim();
  const course = String(row['المادة'] ?? row['course'] ?? '').trim();
  const classValue = String(row['الفئة'] ?? row['class'] ?? '').trim();
  const supervisor = String(row['المشرف'] ?? row['supervisor'] ?? '').trim();
  const startedAt = String(row['بدأت في'] ?? row['started_at'] ?? row['التاريخ'] ?? '').trim();
  const endedAt = String(row.ended_at ?? row['انتهت في'] ?? '').trim();
  const studentYear = String(row.student_year ?? '').trim();
  const status = String(row['الحالة'] ?? row.status ?? '').trim();
  const sessionDate = String(row.session_date ?? startedAt.slice(0, 10)).trim();
  const isPaperImport = row.is_paper_import === true;
  if (!id || !course || !classValue || !startedAt) return null;
  return { id, course, classValue, supervisor, startedAt, endedAt, studentYear, status, sessionDate, isPaperImport };
};

const isMissingSessionTableError = (error: { code?: string; message?: string } | null | undefined) => {
  const message = String(error?.message || '').toLowerCase();
  return error?.code === 'PGRST205'
    || message.includes('could not find the table')
    || message.includes('does not exist')
    || message.includes('relation')
    || message.includes('not found');
};

const loadRecentAttendanceSessions = async () => {
  const { data, error } = await supabase.from(tableCandidates.sessions[0]).select('*');
  if (error) {
    if (isMissingSessionTableError(error)) return [];
    throw error;
  }

  return (Array.isArray(data) ? data as Record<string, unknown>[] : [])
    .map(normalizeSessionRow)
    .filter((session): session is RecentAttendanceSession => Boolean(session))
    .filter((session) => ['نشطة', 'منتهية', 'محفوظة'].includes(session.status))
    .sort((left, right) => Date.parse(right.startedAt) - Date.parse(left.startedAt));
};

const createAttendanceSession = async (course: string, classValue: string, supervisor: string, year: string, sessionDate: string, isPaperImport: boolean) => {
  const session: RecentAttendanceSession = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    course,
    classValue,
    supervisor: supervisor || 'مشرف غير محدد',
    startedAt: new Date().toISOString(),
    endedAt: '',
    studentYear: year,
    status: 'نشطة',
    sessionDate,
    isPaperImport,
  };

  const { error } = await supabase.from(tableCandidates.sessions[0]).insert([{
    session_id: session.id,
    session_key: `${getSessionKey(session.course, session.classValue)}::${session.id}`,
    المادة: session.course,
    الفئة: session.classValue,
    المشرف: session.supervisor,
    student_year: year,
    started_at: session.startedAt,
    session_date: sessionDate,
    is_paper_import: isPaperImport,
    الحالة: 'نشطة',
  }]);

  if (error) return { session: null, error };
  return { session, error: null };
};

const closeSavedAttendanceSession = async (sessionId: string) => {
  const { data, error } = await supabase
    .from(tableCandidates.sessions[0])
    .update({ الحالة: 'محفوظة', ended_at: new Date().toISOString(), attendance_draft: {} })
    .eq('session_id', sessionId)
    .eq('الحالة', 'نشطة')
    .select('session_id')
    .maybeSingle();

  if (error) return false;
  if (data) return true;

  const { data: savedSession, error: lookupError } = await supabase
    .from(tableCandidates.sessions[0])
    .select('session_id')
    .eq('session_id', sessionId)
    .eq('الحالة', 'محفوظة')
    .maybeSingle();
  return !lookupError && Boolean(savedSession);
};

const stripAutoGeneratedWarningIds = (payload: Record<string, unknown>) => {
  const sanitized = { ...payload };
  ['warnig_id', 'warning_id', 'warningId', 'warnigId', 'id'].forEach((key) => {
    delete sanitized[key];
  });
  return sanitized;
};

const findSupervisorLogin = async (username: string, password: string) => {
  const tableName = 'المشرفين';
  const normalizedInputPassword = normalizeSupervisorValue(password);

  const usernameColumns = ['اسم المستخدم', 'username', 'اسم_المستخدم', 'user_name'];
  let row: Record<string, unknown> | null = null;
  for (const column of usernameColumns) {
    const lookup = await supabase.from(tableName).select('*').eq(column, username).maybeSingle();
    if (!lookup.error && lookup.data) {
      row = lookup.data as Record<string, unknown>;
      break;
    }
    if (lookup.error) {
      const message = lookup.error.message.toLowerCase();
      if (message.includes('column') || message.includes('does not exist') || message.includes('not found')) continue;
      throw lookup.error;
    }
  }

  if (row) {
    const rawPassword = row['كلمة المرور'] ?? row.password ?? row['password'] ?? row['كلمة_المرور'] ?? row['pass'] ?? '';
    const rawDegree = row['الدرجة'] ?? row.degree ?? row['degree'] ?? row['درجه'] ?? row['rank'] ?? '';
    const degreeValue = getSupervisorDegree(row);
    const isAllowedDegree = ['1', '2', '3', '4', 'exam'].includes(degreeValue)
      || ['moderator', 'مودرييتور', 'monitor', 'مراقب', 'supervisor', 'سوبر', 'فايزور', 'faizur', 'fayzor', 'supervisor4', 'exam', 'examstaff', 'exams', 'امتحانات', 'امتحان'].includes(normalizeText(rawDegree).replace(/\s+/g, '').toLowerCase());

    if (normalizeSupervisorValue(rawPassword) !== normalizedInputPassword) return { match: false, reason: 'password', row, tableName };
    if (!isAllowedDegree) return { match: false, reason: 'degree', row, expectedDegree: rawDegree, tableName };
    return { match: true, row, tableName };
  }

  return { match: false, reason: 'username', tableName };
};

const fetchStudentsByClass = async (selectedClass: string, selectedYear: string) => {
  for (const tableName of tableCandidates.students) {
    const rows: StudentRow[] = [];
    for (let offset = 0; offset < 100000; offset += 500) {
      let query = supabase.from(tableName)
        .select('"الرقم الجامعي", "اسم الطالب", "اسم الاب", "الكنية", "الفئة", "السنه الدراسية", "avatar_url"')
        .order('الرقم الجامعي', { ascending: true })
        .range(offset, offset + 499);
      if (selectedClass) query = query.eq('الفئة', selectedClass);
      if (selectedYear) query = query.eq('السنه الدراسية', selectedYear);
      const { data, error } = await query;
      if (error) {
        const lowerMessage = error.message.toLowerCase();
        if (lowerMessage.includes('does not exist') || lowerMessage.includes('relation')) break;
        throw error;
      }
      rows.push(...(data ?? []) as StudentRow[]);
      if ((data ?? []).length < 500) break;
    }
    if (rows.length || tableName === tableCandidates.students[tableCandidates.students.length - 1]) return rows;
  }

  return [] as StudentRow[];
};

const saveWarningRecord = async (student: StudentRow, course: string, classValue: string, status: 'absent' | 'present', supervisor: string, absenceReason?: AbsenceReason | '', warningDateOverride?: string, sessionId?: string) => {
  const studentId = getStudentIdentifier(student);
  if (!studentId) {
    console.warn('[attendance][warning] student id missing before insert', { student, course, classValue, status });
    return false;
  }

  if (!course || !classValue) {
    console.warn('[attendance][warning] missing course/class before insert', { studentId, course, classValue, status });
    return false;
  }

  const warningDate = warningDateOverride?.trim()
    ? warningDateOverride.trim().slice(0, 10)
    : new Date().toISOString().split('T')[0];
  const warningTime = new Date().toLocaleTimeString('en-GB', { hour12: false });
  const courseName = course || 'غير محددة';
  const finalReason = status === 'absent' ? normalizeAbsenceReason(absenceReason) : 'حضور';
  const reasonText = status === 'absent' ? `غياب في مادة ${courseName}` : `حضور في مادة ${courseName}`;
  const detailsText = status === 'absent' ? finalReason : '';

  const existingWarnings = await supabase.from('الإنذارات')
    .select('*')
    .eq('الرقم الجامعي', studentId)
    .eq('التاريخ', warningDate);
  if (!existingWarnings.error && (existingWarnings.data ?? []).some((row) => {
    const record = row as Record<string, unknown>;
    return String(record['السبب'] ?? '') === reasonText
      && String(record['التفاصيل'] ?? '') === detailsText
      && (!sessionId || String(record.session_id ?? '') === sessionId);
  })) return true;
  if (existingWarnings.error) {
    console.warn('[attendance][warning] existing warning lookup failed; insert will still be attempted', {
      studentId,
      course,
      error: existingWarnings.error.message,
    });
  }

  const baseRecord = stripAutoGeneratedWarningIds({
    'الرقم الجامعي': studentId,
    'اسم الطالب': getFullStudentName(student),
    'نوع الإنذار': status === 'absent' ? 'إنذار غياب' : 'حضور',
    'السبب': reasonText,
    'التفاصيل': detailsText,
    'التاريخ': warningDate,
    'الوقت': warningTime,
    'المشرف': supervisor || 'مشرف غير محدد',
    'تم الإرسال': true,
    ...(sessionId ? { session_id: sessionId } : {}),
  });

  const payloadVariants = [baseRecord, { ...baseRecord, 'الوقت': undefined, 'المشرف': undefined }];

  for (const tableName of tableCandidates.warnings) {
    for (const payload of payloadVariants) {
      console.log('[attendance][warning] attempting insert', {
        tableName,
        payloadKeys: Object.keys(payload),
        payload,
        studentId,
        course,
        classValue,
        status,
      });

      try {
        const cleanPayload = Object.fromEntries(Object.entries(payload).filter(([, value]) => value !== undefined));
        const { data, error } = await supabase.from(tableName).insert([cleanPayload]).select();
        console.log('[attendance][warning] insert response', { tableName, data, error: error ? error.message : null });

        if (!error) return true;
        const lowerMessage = error.message.toLowerCase();
        if (lowerMessage.includes('does not exist') || lowerMessage.includes('relation') || lowerMessage.includes('column') || lowerMessage.includes('not found')) {
          console.warn('[attendance][warning] table/column mismatch', { tableName, error: error.message, payloadKeys: Object.keys(payload) });
          continue;
        }

        console.error('[attendance][warning] insert failed', { tableName, error: error.message, payloadKeys: Object.keys(payload), payload });
        return false;
      } catch (error) {
        console.error('[attendance][warning] api exception', { tableName, error: getSupabaseErrorText(error), payloadKeys: Object.keys(payload), payload });
      }
    }
  }

  console.warn('[attendance][warning] all warning insert attempts failed', { studentId, course, classValue, status, attemptedTables: tableCandidates.warnings });
  return false;
};

const saveAttendanceRecord = async (student: StudentRow, course: string, classValue: string, status: AttendanceStatus, supervisor: string, absenceReason?: AbsenceReason | '', attendanceDateOverride?: string, sessionId?: string) => {
  const studentId = getStudentIdentifier(student);
  if (!studentId) {
    console.warn('[attendance][save] student id missing before insert', { student, course, classValue, status });
    return false;
  }

  if (!course || !classValue) {
    console.warn('[attendance][save] missing course/class before insert', { studentId, course, classValue, status });
    return false;
  }

  const attendanceDate = attendanceDateOverride?.trim()
    ? attendanceDateOverride.trim().slice(0, 10)
    : new Date().toISOString().split('T')[0];
  const attendanceTime = new Date().toLocaleTimeString('en-GB', { hour12: false });

  const finalAbsenceReason = status === 'absent' ? normalizeAbsenceReason(absenceReason) : '';
  const baseRecord = {
    'التاريخ': attendanceDate,
    'الوقت': attendanceTime,
    'الرقم الجامعي': studentId,
    'اسم الطالب': getFullStudentName(student),
    'المادة': course,
    'الفئة': classValue,
    'الحالة': status === 'present' ? 'حاضر' : status === 'absent' ? 'غائب' : 'بانتظار',
    'المشرف': supervisor || 'مشرف غير محدد',
    ...(sessionId ? { session_id: sessionId } : {}),
    ...(status === 'absent' ? { 'تفاصيل الغياب': finalAbsenceReason } : {}),
  };

  let existingRecordsQuery = supabase.from('الحضور')
    .select('*')
    .eq('الرقم الجامعي', studentId)
    .eq('المادة', course)
    .eq('الفئة', classValue)
    .eq('التاريخ', attendanceDate);
  if (sessionId) existingRecordsQuery = existingRecordsQuery.eq('session_id', sessionId);
  const existingRecords = await existingRecordsQuery;
  if (!existingRecords.error) {
    const currentStatus = baseRecord['الحالة'];
    const existing = (existingRecords.data ?? []).find((row) => {
      const record = row as Record<string, unknown>;
      return String(record['الحالة'] ?? record.status ?? '').trim() === currentStatus;
    });
    if (existing) return true;

    const conflictingRecord = existingRecords.data?.[0] as Record<string, unknown> | undefined;
    if (conflictingRecord && (conflictingRecord['الحالة'] !== undefined || conflictingRecord.status !== undefined)) {
      let updateQuery = supabase.from('الحضور')
        .update({
          'الحالة': currentStatus,
          'الوقت': attendanceTime,
          'المشرف': supervisor || 'مشرف غير محدد',
          ...(sessionId ? { session_id: sessionId } : {}),
          'تفاصيل الغياب': status === 'absent' ? finalAbsenceReason : null,
        })
        .eq('الرقم الجامعي', studentId)
        .eq('المادة', course)
        .eq('الفئة', classValue)
        .eq('التاريخ', attendanceDate);
      if (sessionId) updateQuery = updateQuery.eq('session_id', sessionId);
      const { error } = await updateQuery;
      if (!error) return true;
      console.error('[attendance][save] existing record update failed', { studentId, course, classValue, error: error.message });
      return false;
    }
  } else if (!isDatabaseTableMissing(existingRecords.error)) {
    console.warn('[attendance][save] existing attendance lookup failed; insert will still be attempted', {
      studentId,
      course,
      classValue,
      error: existingRecords.error.message,
    });
  }

  const payloadVariants = [baseRecord, { ...baseRecord, 'المشرف': undefined }];

  for (const tableName of tableCandidates.attendance) {
    for (const payload of payloadVariants) {
      console.log('[attendance][save] attempting insert', {
        tableName,
        payloadKeys: Object.keys(payload),
        payload,
        studentId,
        course,
        classValue,
        status,
      });

      try {
        const cleanPayload = Object.fromEntries(Object.entries(payload).filter(([, value]) => value !== undefined));
        const { data, error } = await supabase.from(tableName).insert([cleanPayload]).select();
        console.log('[attendance][save] insert response', { tableName, data, error: error ? error.message : null });

        if (!error) return true;
        const lowerMessage = error.message.toLowerCase();
        if (lowerMessage.includes('does not exist') || lowerMessage.includes('relation') || lowerMessage.includes('column') || lowerMessage.includes('not found')) {
          console.warn('[attendance][save] table/column mismatch', { tableName, error: error.message, payloadKeys: Object.keys(payload) });
          continue;
        }

        console.error('[attendance][save] insert failed', { tableName, error: error.message, payloadKeys: Object.keys(payload), payload });
        return false;
      } catch (error) {
        console.error('[attendance][save] api exception', { tableName, error: getSupabaseErrorText(error), payloadKeys: Object.keys(payload), payload });
      }
    }
  }

  console.warn('[attendance][save] all attendance insert attempts failed', { studentId, course, classValue, status, attemptedTables: tableCandidates.attendance });
  return false;
};

const savePendingAttendanceJob = async (job: PendingAttendanceJob) => {
  const attendanceDate = job.attendanceDate ?? job.queuedAt.slice(0, 10);
  if (job.type === 'delete_warning') {
    const studentId = getStudentIdentifier(job.student);
    if (!studentId) return false;
    let warningQuery = supabase.from('الإنذارات')
      .delete()
      .eq('الرقم الجامعي', studentId)
      .eq('التاريخ', attendanceDate);
    if (job.sessionId) warningQuery = warningQuery.eq('session_id', job.sessionId);
    const { error } = await warningQuery;
    return !error;
  }
  if (job.type === 'delete') {
    return deleteAttendanceAndWarningForSession(
      job.student,
      job.course,
      job.classValue,
      attendanceDate,
      job.sessionId,
    );
  }
  if (job.type === 'warning') {
    return saveWarningRecord(job.student, job.course, job.classValue, 'absent', job.supervisor, job.absenceReason, attendanceDate, job.sessionId);
  }

  return saveAttendanceRecord(job.student, job.course, job.classValue, job.status, job.supervisor, job.absenceReason, attendanceDate, job.sessionId);
};

const deleteAttendanceAndWarningForSession = async (
  student: StudentRow,
  course: string,
  classValue: string,
  attendanceDate: string,
  sessionId?: string,
) => {
  const studentId = getStudentIdentifier(student);
  if (!studentId) return false;

  let attendanceQuery = supabase.from('الحضور')
    .delete()
    .eq('الرقم الجامعي', studentId)
    .eq('المادة', course)
    .eq('الفئة', classValue)
    .eq('التاريخ', attendanceDate);
  if (sessionId) attendanceQuery = attendanceQuery.eq('session_id', sessionId);
  const attendanceResult = await attendanceQuery;

  let warningQuery = supabase.from('الإنذارات')
    .delete()
    .eq('الرقم الجامعي', studentId)
    .eq('التاريخ', attendanceDate);
  if (sessionId) warningQuery = warningQuery.eq('session_id', sessionId);
  const warningResult = await warningQuery;

  return !attendanceResult.error && !warningResult.error;
};

const flushPendingAttendanceJobs = async () => {
  if (pendingAttendanceFlushInProgress || (typeof navigator !== 'undefined' && !navigator.onLine)) return 0;

  const jobs = [...new Map(readPendingAttendanceJobs().map((job) => [getAttendanceJobKey(job), job])).values()];
  if (!jobs.length) return 0;

  pendingAttendanceFlushInProgress = true;
  try {
    const results = await Promise.all(jobs.map(async (job) => ({
      job,
      saved: await savePendingAttendanceJob(job),
    })));
    const failedKeys = new Set(results.filter((result) => !result.saved).map((result) => getAttendanceJobKey(result.job)));
    const initialKeys = new Set(jobs.map(getAttendanceJobKey));
    const latestJobs = readPendingAttendanceJobs();
    const remainingJobs = latestJobs.filter((job) => (
      failedKeys.has(getAttendanceJobKey(job)) || !initialKeys.has(getAttendanceJobKey(job))
    ));
    writePendingAttendanceJobs([...new Map(remainingJobs.map((job) => [getAttendanceJobKey(job), job])).values()]);
    return results.filter((result) => result.saved).length;
  } finally {
    pendingAttendanceFlushInProgress = false;
  }
};

export default function AttendancePage() {
  const [selectedCourse, setSelectedCourse] = useState('');
  const [selectedClass, setSelectedClass] = useState('أ');
  const [selectedYear, setSelectedYear] = useState('أولى');
  const [notice, setNotice] = useState('يرجى تسجيل دخول المشرف لبدء الجلسة');
  const [messageComposer, setMessageComposer] = useState<{ student: StudentRow; channel: 'telegram' | 'email' } | null>(null);
  const [messageComposerText, setMessageComposerText] = useState('');
  const [messageComposerSending, setMessageComposerSending] = useState(false);
  const [sessionActive, setSessionActive] = useState(false);
  const [historicalAttendanceMode, setHistoricalAttendanceMode] = useState(false);
  const [selectedAttendanceDate, setSelectedAttendanceDate] = useState(getLocalDate);
  const [attendanceWindowOpen, setAttendanceWindowOpen] = useState(isAttendanceBusinessHours());
  const [students, setStudents] = useState<StudentRow[]>([]);
  const [attendanceStudentSearch, setAttendanceStudentSearch] = useState('');
  const [selectedAttendancePhoto, setSelectedAttendancePhoto] = useState<{ url: string; name: string } | null>(null);
  const [attendanceData, setAttendanceData] = useState<Record<string, AttendanceEntry>>({});
  const [loading, setLoading] = useState(false);
  const [isSendingTelegramToAll, setIsSendingTelegramToAll] = useState(false);
  const [showQrScanner, setShowQrScanner] = useState(false);
  const [qrScannerLoading, setQrScannerLoading] = useState(false);
  const [qrScannerError, setQrScannerError] = useState('');
  const [qrScanSuccess, setQrScanSuccess] = useState(false);
  const [scannedStudentName, setScannedStudentName] = useState('');
  const [attendanceChallengeQr, setAttendanceChallengeQr] = useState('');
  const [attendanceChallengeQrImage, setAttendanceChallengeQrImage] = useState('');
  const [showAttendanceChallengeQr, setShowAttendanceChallengeQr] = useState(false);
  const [audioChallengeBusy, setAudioChallengeBusy] = useState(false);
  const [audioChallengeStatus, setAudioChallengeStatus] = useState('');
  const [attendanceToneFrequency, setAttendanceToneFrequency] = useState(19000);
  const qrVideoRef = useRef<HTMLVideoElement | null>(null);
  const qrScannerControlsRef = useRef<{ stop: () => void } | null>(null);
  const qrScanHandlerRef = useRef<(rawValue: string) => void>(() => undefined);
  const scannedQrStudentIdsRef = useRef<Set<string>>(new Set());
  const qrScanSuccessTimerRef = useRef<number | null>(null);
  const attendanceToneCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!selectedAttendancePhoto) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSelectedAttendancePhoto(null);
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [selectedAttendancePhoto]);
  useEffect(() => {
    if (!attendanceChallengeQr) {
      setAttendanceChallengeQrImage('');
      return;
    }
    let cancelled = false;
    void QRCode.toDataURL(attendanceChallengeQr, { width: 260, margin: 2 })
      .then((image) => {
        if (!cancelled) setAttendanceChallengeQrImage(image);
      })
      .catch((error: unknown) => {
        console.error('Attendance QR generation failed:', error);
        if (!cancelled) setAudioChallengeStatus('تعذر إنشاء QR البديل على هذا الجهاز.');
      });
    return () => { cancelled = true; };
  }, [attendanceChallengeQr]);
  const [supervisorLoggedIn, setSupervisorLoggedIn] = useState(false);
  const [supervisorSessionReady, setSupervisorSessionReady] = useState(false);
  const [supervisorUsername, setSupervisorUsername] = useState<string>('');
  const [supervisorPassword, setSupervisorPassword] = useState('');
  const [supervisorAccountType, setSupervisorAccountType] = useState<'supervisor' | 'support_student' | null>(null);
  const [rememberSupervisorCredentials, setRememberSupervisorCredentials] = useState(true);
  const [supervisorFeatures, setSupervisorFeatures] = useState<SupervisorFeature[]>([]);
  const [supervisorDegree, setSupervisorDegree] = useState('');
  const [selectedFeature, setSelectedFeature] = useState<SupervisorFeature | null>(null);
  const [studentFeedback, setStudentFeedback] = useState<StudentFeedback[]>([]);
  const [studentFeedbackLoading, setStudentFeedbackLoading] = useState(false);
  const [deletingStudentFeedbackId, setDeletingStudentFeedbackId] = useState('');
  const [studentFeedbackError, setStudentFeedbackError] = useState('');
  const [recentSessions, setRecentSessions] = useState<RecentAttendanceSession[]>([]);
  const [activeSession, setActiveSession] = useState<RecentAttendanceSession | null>(null);
  const [selectedSessionDetails, setSelectedSessionDetails] = useState<{ session: RecentAttendanceSession; records: AttendanceSessionDetailRecord[] } | null>(null);
  const [sessionDetailsLoading, setSessionDetailsLoading] = useState(false);
  const [attendanceExportScope, setAttendanceExportScope] = useState<'all' | 'course' | 'date' | 'session'>('all');
  const [attendanceExportCourse, setAttendanceExportCourse] = useState('');
  const [attendanceExportDate, setAttendanceExportDate] = useState('');
  const [attendanceExportSessionId, setAttendanceExportSessionId] = useState('');
  const [attendanceExporting, setAttendanceExporting] = useState(false);
  const [attendanceSnapshotHydrated, setAttendanceSnapshotHydrated] = useState(false);
  const saveInProgressRef = useRef(false);
  const handledSessionLinkRef = useRef('');
  const attendanceDraftSyncRef = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(activeAttendanceSnapshotKey);
      if (!raw) {
        setAttendanceSnapshotHydrated(true);
        return;
      }
      const snapshot = JSON.parse(raw) as {
        session: RecentAttendanceSession;
        students: StudentRow[];
        attendanceData: Record<string, AttendanceEntry>;
        selectedCourse: string;
        selectedClass: string;
        selectedYear: string;
        selectedAttendanceDate?: string;
        historicalAttendanceMode?: boolean;
        sessionActive?: boolean;
      };
      if (!snapshot?.session?.id) {
        setAttendanceSnapshotHydrated(true);
        return;
      }
      const restoredSession = {
        ...snapshot.session,
        sessionDate: snapshot.session.sessionDate || snapshot.session.startedAt.slice(0, 10),
        isPaperImport: snapshot.session.isPaperImport ?? snapshot.session.sessionDate < getLocalDate(),
      };
      setActiveSession(restoredSession.status === 'نشطة' ? restoredSession : null);
      setStudents(snapshot.students ?? []);
      setAttendanceData(snapshot.attendanceData ?? {});
      setSelectedCourse(snapshot.selectedCourse ?? snapshot.session.course);
      setSelectedClass(snapshot.selectedClass ?? snapshot.session.classValue);
      setSelectedYear(snapshot.selectedYear ?? snapshot.session.studentYear);
      setSelectedAttendanceDate(snapshot.selectedAttendanceDate ?? restoredSession.sessionDate);
      setHistoricalAttendanceMode(snapshot.historicalAttendanceMode ?? (restoredSession.isPaperImport || restoredSession.sessionDate < getLocalDate()));
      const restoredSessionActive = typeof snapshot.sessionActive === 'boolean'
        ? snapshot.sessionActive && restoredSession.status === 'نشطة'
        : restoredSession.status === 'نشطة';
      setSessionActive(restoredSessionActive);
      setNotice('تمت استعادة جلسة الحضور وحالتها بعد تحديث الصفحة أو فقدان الاتصال مؤقتاً.');
    } catch (error) {
      console.error('Attendance snapshot restore failed:', error);
      window.localStorage.removeItem(activeAttendanceSnapshotKey);
    } finally {
      setAttendanceSnapshotHydrated(true);
    }
  }, []);

  useEffect(() => {
    if (!attendanceSnapshotHydrated) return;
    if (!activeSession) {
      window.localStorage.removeItem(activeAttendanceSnapshotKey);
      return;
    }
    window.localStorage.setItem(activeAttendanceSnapshotKey, JSON.stringify({
      session: activeSession,
      students,
      attendanceData,
      selectedCourse,
      selectedClass,
      selectedYear,
      selectedAttendanceDate,
      historicalAttendanceMode,
      sessionActive,
    }));
  }, [attendanceSnapshotHydrated, activeSession, students, attendanceData, selectedCourse, selectedClass, selectedYear, selectedAttendanceDate, historicalAttendanceMode, sessionActive]);
  const [adminAttendance, setAdminAttendance] = useState<AdminRecord[]>([]);
  const [adminWarnings, setAdminWarnings] = useState<AdminRecord[]>([]);
  const [adminStudentNames, setAdminStudentNames] = useState<Record<string, string>>({});
  const [adminStudentYears, setAdminStudentYears] = useState<Record<string, string>>({});
  const [adminStudentClasses, setAdminStudentClasses] = useState<Record<string, string>>({});
  const [supervisorRecords, setSupervisorRecords] = useState<AdminRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<AdminRecord[]>([]);
  const [auditLogNextOffset, setAuditLogNextOffset] = useState<number | null>(null);
  const [auditLogLoadedStudentId, setAuditLogLoadedStudentId] = useState('');
  const [auditLogsLoadingMore, setAuditLogsLoadingMore] = useState(false);
  const [auditLogSearch, setAuditLogSearch] = useState('');
  const [auditLogStudentId, setAuditLogStudentId] = useState('');
  const [auditLogUserType, setAuditLogUserType] = useState('all');
  const [auditLogActionType, setAuditLogActionType] = useState('all');
  const [supervisorForm, setSupervisorForm] = useState({ username: '', password: '', degree: '3' });
  const [supervisorProfileForm, setSupervisorProfileForm] = useState({ currentPassword: '', newPassword: '', confirmPassword: '' });
  const [supervisorProfileLoading, setSupervisorProfileLoading] = useState(false);
  const [teacherAccountRows, setTeacherAccountRows] = useState<AdminRecord[]>([]);
  const [teacherAccountDrafts, setTeacherAccountDrafts] = useState<Record<string, { name: string; username: string; password: string; isActive: boolean }>>({});
  const [selectedTeacherAccountId, setSelectedTeacherAccountId] = useState('');
  const [creatingTeacherAccount, setCreatingTeacherAccount] = useState(false);
  const [newTeacherAccountDraft, setNewTeacherAccountDraft] = useState({ name: '', username: '', password: '', isActive: true });
  const [teacherAccountLoading, setTeacherAccountLoading] = useState(false);
  const [savingTeacherAccountId, setSavingTeacherAccountId] = useState('');
  const [teacherAccountNotice, setTeacherAccountNotice] = useState('');
  const [teacherAccountNoticeType, setTeacherAccountNoticeType] = useState<'error' | 'success'>('success');
  const [academicTeachers, setAcademicTeachers] = useState<AcademicTeacher[]>([]);
  const [academicSubjects, setAcademicSubjects] = useState<AcademicSubject[]>([]);
  const [academicStudents, setAcademicStudents] = useState<AcademicStudent[]>([]);
  const [academicStudentStatuses, setAcademicStudentStatuses] = useState<AcademicStudentSubjectStatus[]>([]);
  const [studentStatusDraft, setStudentStatusDraft] = useState({
    studentId: '',
    subjectId: '',
    status: 'حامل' as 'حامل' | 'مرفع',
    hasPreviousCoursework: false,
    previousCourseworkScore: '',
  });
  const [academicClasses, setAcademicClasses] = useState<AcademicClass[]>([]);
  const [academicSchedule, setAcademicSchedule] = useState<AcademicScheduleItem[]>([]);
  const [academicManagementLoading, setAcademicManagementLoading] = useState(false);
  const [academicManagementLoaded, setAcademicManagementLoaded] = useState(false);
  const [academicManagementSaving, setAcademicManagementSaving] = useState(false);
  const [academicManagementNotice, setAcademicManagementNotice] = useState('');
  const [academicManagementNoticeType, setAcademicManagementNoticeType] = useState<'error' | 'success'>('success');
  const [teacherGradesById, setTeacherGradesById] = useState<Record<string, AcademicTeacherGrade[]>>({});
  const [expandedTeacherGradesId, setExpandedTeacherGradesId] = useState('');
  const [loadingTeacherGradesId, setLoadingTeacherGradesId] = useState('');
  const [teacherDraft, setTeacherDraft] = useState({ id: '', name: '', username: '', password: '', isActive: true });
  const [subjectDraft, setSubjectDraft] = useState({ id: '', name: '', studentYear: 'أولى', teacherId: '' });
  const [classDraft, setClassDraft] = useState({ id: '', name: '', studentYear: 'أولى', capacity: '' });
  const [scheduleDraft, setScheduleDraft] = useState({
    id: '',
    studentYear: 'أولى',
    subject: '',
    teacherId: '',
    day: 'الأحد',
    startTime: '',
    endTime: '',
    type: 'محاضرة',
    location: '',
    groupName: '',
  });
  const [editingSupervisorId, setEditingSupervisorId] = useState('');
  const [adminLoading, setAdminLoading] = useState(false);
  const [adminSearch, setAdminSearch] = useState('');
  const [adminCourseFilter, setAdminCourseFilter] = useState('');
  const [adminDateFrom, setAdminDateFrom] = useState('');
  const [adminDateTo, setAdminDateTo] = useState('');
  const [adminYearFilter, setAdminYearFilter] = useState('');
  const [adminClassFilter, setAdminClassFilter] = useState('');
  const [adminRecordType, setAdminRecordType] = useState<'all' | 'present' | 'absent'>('all');
  const [studentDirectory, setStudentDirectory] = useState<StudentRow[]>([]);
  const [studentDirectoryTotalCount, setStudentDirectoryTotalCount] = useState(0);
  const [studentDirectoryPage, setStudentDirectoryPage] = useState(0);
  const [studentDirectoryHasMore, setStudentDirectoryHasMore] = useState(false);
  const [studentDirectoryLoading, setStudentDirectoryLoading] = useState(false);
  const [studentDirectorySearch, setStudentDirectorySearch] = useState('');
  const [studentClassFilter, setStudentClassFilter] = useState('');
  const [studentYearFilter, setStudentYearFilter] = useState('');
  const [studentSectionFilter, setStudentSectionFilter] = useState('');
  const [studentWarningTarget, setStudentWarningTarget] = useState<StudentWarningTarget | null>(null);
  const [studentWarningReason, setStudentWarningReason] = useState('');
  const [studentWarningDetails, setStudentWarningDetails] = useState('');
  const [studentWarningSaving, setStudentWarningSaving] = useState(false);
  const [studentExporting, setStudentExporting] = useState(false);
  const [showStudentExportColumns, setShowStudentExportColumns] = useState(false);
  const [studentExportColumns, setStudentExportColumns] = useState({
    studentId: true,
    fullName: true,
    fatherName: true,
    surname: true,
    section: true,
    className: true,
    year: true,
    phone: true,
    email: true,
    registrationType: true,
    note: false,
    telegramChatId: false,
  });
  const [editingStudentId, setEditingStudentId] = useState('');
  const [editingStudentDraft, setEditingStudentDraft] = useState<Record<string, string>>({});
  const [deletingStudentId, setDeletingStudentId] = useState('');
  const [selectedStudentFile, setSelectedStudentFile] = useState<StudentRow | null>(null);
  const [studentFileGrades, setStudentFileGrades] = useState<SupervisorStudentGrade[] | null>(null);
  const [studentFileGradesLoading, setStudentFileGradesLoading] = useState(false);
  const [studentFileGradesError, setStudentFileGradesError] = useState('');
  const [studentPhotoPreview, setStudentPhotoPreview] = useState<{ url: string; name: string } | null>(null);
  const [showCreateStudentForm, setShowCreateStudentForm] = useState(false);
  const [newStudentForm, setNewStudentForm] = useState<Record<string, string>>({
    'الرقم الجامعي': '',
    'كلمة السر': '',
    'اسم الطالب': '',
    'اسم الاب': '',
    'الكنية': '',
    'القسم': defaultStudentSection,
    'الفئة': '',
    'السنه الدراسية': '',
    'رقم الهاتف': '',
    'البريد الإلكتروني': '',
    'نوع التسجيل': 'جديد',
    'ملاحظة': '',
  });
  const [showNewStudentPassword, setShowNewStudentPassword] = useState(false);
  const [showEditingStudentPassword, setShowEditingStudentPassword] = useState(false);

  const refreshSupervisorSessionFromDatabase = async (usernameOverride?: string, currentSupervisorUsername?: string) => {
    const activeUsername = (usernameOverride ?? currentSupervisorUsername ?? supervisorUsername).trim();
    if (!activeUsername || typeof window === 'undefined') return;

    try {
      const password = window.localStorage.getItem(rememberedSupervisorPasswordKey) || supervisorPassword;
      const response = password ? await fetch('/api/student-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({ action: 'validate-dashboard-session', username: activeUsername, password }),
      }) : null;
      const result = response?.ok ? await response.json() as {
        success?: boolean;
        accountType?: 'supervisor' | 'support_student';
        degree?: string;
      } : null;
      if (!result?.success || !result.accountType) {
        window.localStorage.removeItem(supervisorSessionStorageKey);
        setSupervisorLoggedIn(false);
        setSupervisorFeatures([]);
        setSupervisorDegree('');
        setSupervisorAccountType(null);
        setSelectedFeature(null);
        setNotice('انتهت صلاحية الجلسة أو لم تعد للحساب صلاحية لوحة التحكم. سجّل الدخول مجددًا.');
        return;
      }

      const isSupportStudent = result.accountType === 'support_student';
      const liveDegree = isSupportStudent ? '4' : getSupervisorDegree({ 'الدرجة': result.degree }) || '3';
      const liveFeatures = getSupervisorFeatures(liveDegree);
      if (!liveFeatures.length) {
        window.localStorage.removeItem(supervisorSessionStorageKey);
        setSupervisorLoggedIn(false);
        setSupervisorFeatures([]);
        setSupervisorDegree('');
        setSupervisorAccountType(null);
        setSelectedFeature(null);
        setNotice('لا توجد صلاحيات مفعلة لهذا الحساب.');
        return;
      }
      setSupervisorLoggedIn(true);
      setSupervisorUsername(activeUsername);
      setSupervisorPassword(password);
      setSupervisorAccountType(isSupportStudent ? 'support_student' : 'supervisor');
      setSupervisorDegree(liveDegree);
      setSupervisorFeatures(liveFeatures);

      const stored = JSON.parse(window.localStorage.getItem(supervisorSessionStorageKey) || '{}') as Partial<StoredSupervisorSession>;
      const allowedSelectedFeature = stored.selectedFeature && liveFeatures.includes(stored.selectedFeature)
        ? stored.selectedFeature : null;
      setSelectedFeature(allowedSelectedFeature);

      window.localStorage.setItem(supervisorSessionStorageKey, JSON.stringify({
        username: activeUsername,
        degree: liveDegree,
        features: liveFeatures,
        selectedFeature: allowedSelectedFeature,
        accountType: isSupportStudent ? 'support_student' : 'supervisor',
      } satisfies StoredSupervisorSession));
    } catch (error) {
      console.error('Supervisor session validation failed:', error);
      window.localStorage.removeItem(supervisorSessionStorageKey);
      setSupervisorLoggedIn(false);
      setSupervisorFeatures([]);
      setSupervisorDegree('');
      setSupervisorAccountType(null);
      setSelectedFeature(null);
      setSupervisorPassword('');
      setNotice('تعذر التحقق من الجلسة. سجّل الدخول مجددًا.');
    }
  };

  const syncCurrentSupervisorSession = (nextDegree: string, nextUsername: string) => {
    const nextFeatures = getSupervisorFeatures(nextDegree);
    setSupervisorDegree(nextDegree);
    setSupervisorFeatures(nextFeatures);
    setSupervisorUsername(nextUsername);

    if (nextUsername) {
      const stored = JSON.parse(window.localStorage.getItem(supervisorSessionStorageKey) || '{}') as Partial<StoredSupervisorSession>;
      setSupervisorAccountType(stored.accountType ?? 'supervisor');
      const nextSelectedFeature = stored.selectedFeature && nextFeatures.includes(stored.selectedFeature) ? stored.selectedFeature : null;
      setSelectedFeature(nextSelectedFeature);
      window.localStorage.setItem(supervisorSessionStorageKey, JSON.stringify({
        username: nextUsername,
        degree: nextDegree,
        features: nextFeatures,
        selectedFeature: nextSelectedFeature,
      } satisfies StoredSupervisorSession));
    }
  };

  useEffect(() => {
    let cancelled = false;
    const restoreSession = async () => {
      try {
        const storedSupervisor = window.localStorage.getItem(supervisorSessionStorageKey);
        if (!storedSupervisor) return;
        const session = JSON.parse(storedSupervisor) as StoredSupervisorSession;
        const rememberedUsername = window.localStorage.getItem(rememberedSupervisorUsernameKey) ?? '';
        const rememberedPassword = window.localStorage.getItem(rememberedSupervisorPasswordKey) ?? '';
        if (!session?.username || rememberedUsername !== session.username || !rememberedPassword) {
          window.localStorage.removeItem(supervisorSessionStorageKey);
          setNotice('يرجى تسجيل الدخول مجددًا للتحقق من صلاحيات الحساب.');
          return;
        }
        setSupervisorUsername(session.username);
        setSupervisorPassword(rememberedPassword);
        setNotice('جارٍ التحقق من صلاحيات الجلسة...');
        await refreshSupervisorSessionFromDatabase(session.username, session.username);
      } catch (error) {
        console.error('Supervisor session restore failed:', error);
        window.localStorage.removeItem(supervisorSessionStorageKey);
        setSupervisorLoggedIn(false);
        setNotice('تعذر استعادة الجلسة. سجّل الدخول مجددًا.');
      } finally {
        if (!cancelled) setSupervisorSessionReady(true);
      }
    };
    void restoreSession();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    const refreshAttendanceWindow = () => setAttendanceWindowOpen(isAttendanceBusinessHours());
    refreshAttendanceWindow();
    const timer = window.setInterval(refreshAttendanceWindow, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!sessionActive || !selectedCourse || !selectedClass || !students.length) return;
    if (activeSession?.sessionDate && activeSession.sessionDate < getLocalDate()) return;
    let cancelled = false;
    let loadingCheckIns = false;

    const refreshStudentCheckIns = async () => {
      if (loadingCheckIns) return;
      loadingCheckIns = true;
      try {
        const attendanceDate = activeSession?.sessionDate ?? new Date().toISOString().slice(0, 10);
        const { data, error } = await supabase.from(tableCandidates.attendance[0]).select('*')
          .eq('المادة', selectedCourse)
          .eq('الفئة', selectedClass)
          .eq('التاريخ', attendanceDate)
          .eq('session_id', activeSession?.id ?? '');
        if (error) throw error;
        if (cancelled || !Array.isArray(data)) return;

        const presentByStudent = new Map<string, string>();
        const sessionStudentIds = new Set(students.map(getStudentIdentifier).filter(Boolean));
        (data as Record<string, unknown>[]).forEach((record) => {
          const studentId = String(record['الرقم الجامعي'] ?? record.student_id ?? '').trim();
          const status = String(record['الحالة'] ?? record.status ?? '').trim();
          if (sessionStudentIds.has(studentId) && ['حاضر', 'present'].includes(status)) {
            presentByStudent.set(studentId, String(record['الوقت'] ?? ''));
          }
        });
        if (!presentByStudent.size) return;

        setAttendanceData((current) => {
          const next = { ...current };
          presentByStudent.forEach((timestamp, studentId) => {
            if (next[studentId]?.status !== 'pending' && next[studentId]?.status !== 'absent') return;
            const student = students.find((row) => getStudentIdentifier(row) === studentId);
            if (!student) return;
            next[studentId] = {
              id: studentId,
              name: getFullStudentName(student),
              status: 'present',
              timestamp: timestamp || new Date().toLocaleTimeString('ar-EG'),
              year: normalizeText(student['السنه الدراسية']),
              saved: true,
            };
          });
          return next;
        });
      } catch (error) {
        if (!cancelled) console.error('Student attendance check-in sync failed:', getSupabaseErrorText(error));
      } finally {
        loadingCheckIns = false;
      }
    };

    void refreshStudentCheckIns();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refreshStudentCheckIns();
    }, 4000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [sessionActive, selectedCourse, selectedClass, students, activeSession?.id, activeSession?.sessionDate]);

  useEffect(() => {
    const syncPendingAttendance = async () => {
      const savedCount = await flushPendingAttendanceJobs();
      if (savedCount > 0) {
        setNotice(`تمت مزامنة ${savedCount} عملية حضور معلقة بعد عودة الاتصال.`);
      }
    };

    window.addEventListener('online', syncPendingAttendance);
    void syncPendingAttendance();

    return () => window.removeEventListener('online', syncPendingAttendance);
  }, []);

  const refreshRecentSessions = async () => {
    try {
      setRecentSessions(await loadRecentAttendanceSessions());
    } catch (error) {
      console.error('Recent attendance sessions load failed:', getSupabaseErrorText(error));
    }
  };

  const openSessionDetails = async (session: RecentAttendanceSession) => {
    setSessionDetailsLoading(true);
    try {
      const { data: attendanceRows, error: attendanceError } = await supabase
        .from('الحضور')
        .select('*')
        .eq('session_id', session.id);
      if (attendanceError) throw attendanceError;
      const records = (attendanceRows ?? []).map((row) => {
        const record = row as Record<string, unknown>;
        return {
          studentId: normalizeText(record['الرقم الجامعي'] ?? record.student_id),
          studentName: normalizeText(record['اسم الطالب'] ?? record.student_name),
          status: normalizeText(record['الحالة'] ?? record.status),
          time: normalizeText(record['الوقت'] ?? record.time),
          absenceReason: normalizeText(record['تفاصيل الغياب'] ?? record['التفاصيل'] ?? record.details),
        };
      }).sort((first, second) => first.studentName.localeCompare(second.studentName, 'ar'));
      setSelectedSessionDetails({ session, records });
    } catch (error) {
      console.error('Session details load failed:', error);
      setNotice('تعذر تحميل تفاصيل هذه الجلسة.');
    } finally {
      setSessionDetailsLoading(false);
    }
  };

  const downloadAttendanceSessionsExcel = async () => {
    if (supervisorDegree !== '1') return;
    if (attendanceExportScope === 'course' && !attendanceExportCourse) {
      setNotice('اختر المادة التي تريد تنزيل جلساتها.');
      return;
    }
    if (attendanceExportScope === 'date' && !attendanceExportDate) {
      setNotice('اختر التاريخ الذي تريد تنزيل جلساته.');
      return;
    }
    if (attendanceExportScope === 'session' && !attendanceExportSessionId) {
      setNotice('اختر الجلسة التي تريد تنزيلها.');
      return;
    }

    setAttendanceExporting(true);
    try {
      const response = await fetch('/api/supervisor/attendance-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'export',
          scope: attendanceExportScope,
          course: attendanceExportCourse,
          date: attendanceExportDate,
          sessionId: attendanceExportSessionId,
          username: supervisorUsername,
          password: supervisorPassword,
        }),
      });
      const result = await response.json() as {
        success?: boolean;
        error?: string;
        sessions?: Record<string, unknown>[];
        records?: Record<string, unknown>[];
      };
      if (!response.ok || !result.success) {
        throw new Error(result.error || 'تعذر تجهيز ملف جلسات الحضور.');
      }

      const sessions = (result.sessions ?? [])
        .map(normalizeSessionRow)
        .filter((session): session is RecentAttendanceSession => Boolean(session));
      if (!sessions.length) {
        setNotice('لا توجد جلسات محفوظة ضمن نطاق التصدير المحدد.');
        return;
      }

      const recordsBySession = new Map<string, AttendanceSessionDetailRecord[]>();
      for (const rawRecord of result.records ?? []) {
        const sessionId = normalizeText(rawRecord.session_id ?? rawRecord['معرف الجلسة']);
        if (!sessionId) continue;
        const record = {
          studentId: normalizeText(rawRecord['الرقم الجامعي'] ?? rawRecord.student_id),
          studentName: normalizeText(rawRecord['اسم الطالب'] ?? rawRecord.student_name),
          status: normalizeText(rawRecord['الحالة'] ?? rawRecord.status),
          time: normalizeText(rawRecord['الوقت'] ?? rawRecord.time),
          absenceReason: normalizeText(rawRecord['تفاصيل الغياب'] ?? rawRecord['التفاصيل'] ?? rawRecord.details),
        };
        const sessionRecords = recordsBySession.get(sessionId) ?? [];
        sessionRecords.push(record);
        recordsBySession.set(sessionId, sessionRecords);
      }

      const isPresent = (status: string) => ['حاضر', 'present'].includes(status.trim().toLocaleLowerCase());
      const isAbsent = (status: string) => ['غائب', 'absent'].includes(status.trim().toLocaleLowerCase());
      const statusLabel = (status: string) => isPresent(status) ? 'حاضر' : isAbsent(status) ? 'غائب' : status || 'غير محدد';
      const ExcelJS = await import('exceljs');
      const workbook = new ExcelJS.Workbook();
      workbook.creator = 'بوابة المعهد التقاني لطب الأسنان';
      workbook.created = new Date();
      const logoResponse = await fetch('/institute-logo.png');
      if (!logoResponse.ok) throw new Error('تعذر تحميل شعار المعهد للتصدير.');
      const logoImageId = workbook.addImage({
        buffer: await logoResponse.arrayBuffer(),
        extension: 'png',
      });
      const selectedCourses = [...new Set(sessions.map((session) => session.course))].join('، ');
      const instituteUrl = 'https://my-dti.netlify.app/attendance';
      const summarySheet = workbook.addWorksheet('ملخص الجلسات', {
        views: [{ state: 'frozen', ySplit: 1, rightToLeft: true }],
        pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1 },
      });
      summarySheet.columns = [
        { header: 'معرف الجلسة', key: 'sessionId', width: 38 },
        { header: 'المادة', key: 'course', width: 28 },
        { header: 'الفئة', key: 'classValue', width: 14 },
        { header: 'التاريخ', key: 'date', width: 16 },
        { header: 'المشرف', key: 'supervisor', width: 22 },
        { header: 'عدد الطلاب المسجلين', key: 'total', width: 20 },
        { header: 'عدد الحضور', key: 'present', width: 16 },
        { header: 'عدد الغياب', key: 'absent', width: 16 },
      ];

      const recordsSheet = workbook.addWorksheet('سجلات الحضور', {
        views: [{ state: 'frozen', ySplit: 1, rightToLeft: true }],
        pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1 },
      });
      recordsSheet.columns = [
        { header: 'معرف الجلسة', key: 'sessionId', width: 38 },
        { header: 'المادة', key: 'course', width: 28 },
        { header: 'الفئة', key: 'classValue', width: 14 },
        { header: 'التاريخ', key: 'date', width: 16 },
        { header: 'اسم الطالب', key: 'studentName', width: 28 },
        { header: 'الرقم الجامعي', key: 'studentId', width: 18 },
        { header: 'الحالة', key: 'status', width: 16 },
        { header: 'وقت التسجيل', key: 'time', width: 20 },
        { header: 'تفاصيل الغياب', key: 'absenceReason', width: 24 },
      ];

      const studentSummarySheet = workbook.addWorksheet('ملخص الطلاب', {
        views: [{ state: 'frozen', ySplit: 1, rightToLeft: true }],
        pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1 },
      });
      studentSummarySheet.columns = [
        { header: 'التسلسل', key: 'sequence', width: 12 },
        { header: 'اسم الطالب', key: 'studentName', width: 30 },
        { header: 'الرقم الجامعي', key: 'studentId', width: 18 },
        { header: 'السنة الدراسية', key: 'year', width: 16 },
        { header: 'الفئة', key: 'className', width: 14 },
        { header: 'عدد الحضور', key: 'present', width: 16 },
        { header: 'عدد الغياب', key: 'absent', width: 16 },
      ];

      for (const worksheet of [summarySheet, recordsSheet, studentSummarySheet]) {
        worksheet.insertRows(1, [[], [], [], []]);
        const lastColumn = worksheet === summarySheet ? 'H' : worksheet === recordsSheet ? 'I' : 'G';
        worksheet.mergeCells(`B1:${lastColumn}1`);
        worksheet.mergeCells(`B2:${lastColumn}2`);
        worksheet.mergeCells(`B3:${lastColumn}3`);
        worksheet.mergeCells(`B4:${lastColumn}4`);
        worksheet.getCell('B1').value = 'تفقدات الحضور والغياب';
        worksheet.getCell('B2').value = 'المعهد التقاني لطب الأسنان';
        worksheet.getCell('B3').value = `المادة: ${selectedCourses || 'جميع المواد'}`;
        worksheet.getCell('B4').value = 'جامعة اللاذقية';
        worksheet.addImage(logoImageId, {
          tl: { col: 0, row: 0 },
          ext: { width: 68, height: 68 },
        });
        worksheet.getRow(1).height = 34;
        worksheet.getRow(2).height = 26;
        worksheet.getRow(3).height = 24;
        worksheet.getRow(4).height = 24;
        for (const rowNumber of [1, 2, 3, 4]) {
          const cell = worksheet.getCell(`B${rowNumber}`);
          cell.font = {
            name: 'Arial',
            size: rowNumber === 1 ? 16 : rowNumber === 2 ? 14 : 12,
            bold: true,
            color: { argb: 'FF514326' },
          };
          cell.alignment = {
            horizontal: 'center',
            vertical: 'middle',
            readingOrder: 'rtl',
          };
        }
        worksheet.headerFooter.oddFooter = `&Cجميع الحقوق محفوظة - بوابة المعهد التقاني لطب الأسنان - ${instituteUrl}`;
        worksheet.pageSetup.printTitlesRow = '5:5';
      }

      for (const session of sessions) {
        const sessionRecords = (recordsBySession.get(session.id) ?? [])
          .slice()
          .sort((first, second) => first.studentName.localeCompare(second.studentName, 'ar'));
        const presentCount = sessionRecords.filter((record) => isPresent(record.status)).length;
        const absentCount = sessionRecords.filter((record) => isAbsent(record.status)).length;
        summarySheet.addRow({
          sessionId: session.id,
          course: session.course,
          classValue: session.classValue,
          date: session.sessionDate,
          supervisor: session.supervisor,
          total: sessionRecords.length,
          present: presentCount,
          absent: absentCount,
        });
        for (const record of sessionRecords) {
          recordsSheet.addRow({
            sessionId: session.id,
            course: session.course,
            classValue: session.classValue,
            date: session.sessionDate,
            studentName: record.studentName || record.studentId,
            studentId: record.studentId,
            status: statusLabel(record.status),
            time: record.time,
            absenceReason: record.absenceReason,
          });
        }

        const sortedStudentSummary = [...adminStudentSummary].sort((first, second) =>
          first.name.localeCompare(second.name, 'ar', { sensitivity: 'base' })
          || first.studentId.localeCompare(second.studentId, 'ar')
        );
        sortedStudentSummary.forEach((student, index) => {
          studentSummarySheet.addRow({
            sequence: index + 1,
            studentName: student.name,
            studentId: student.studentId,
            year: student.year,
            className: student.className,
            present: student.present,
            absent: student.absent,
          });
        });
      }

      for (const worksheet of [summarySheet, recordsSheet]) {
        worksheet.getRow(5).height = 30;
        worksheet.getRow(5).eachCell((cell) => {
          cell.font = { name: 'Arial', size: 12, bold: true, color: { argb: 'FFFFFFFF' } };
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFB99A5A' } };
          cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        });
        worksheet.eachRow((row, rowNumber) => {
          if (rowNumber === 5) return;
          row.height = 24;
          row.eachCell((cell) => {
            cell.font = { name: 'Arial', size: 11, color: { argb: 'FF312B20' } };
            cell.alignment = { horizontal: 'right', vertical: 'middle', wrapText: true };
            cell.border = { bottom: { style: 'hair', color: { argb: 'FFE8DFCA' } } };
          });
        });
        worksheet.autoFilter = {
          from: 'A5',
          to: `${worksheet === summarySheet ? 'H' : worksheet === recordsSheet ? 'I' : 'G'}5`,
        };
      }

      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      const exportLabel = attendanceExportScope === 'session'
        ? `${sessions[0].course}-${sessions[0].sessionDate}-${sessions[0].classValue}`
        : attendanceExportScope === 'course'
          ? attendanceExportCourse
          : attendanceExportScope === 'date'
            ? attendanceExportDate
            : 'كل-المواد';
      const safeExportLabel = exportLabel.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/\s+/g, '-');
      link.href = url;
      link.download = `جلسات-الحضور-${safeExportLabel}.xlsx`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice(`تم تنزيل ${sessions.length} جلسة محفوظة في ملف Excel.`);
    } catch (error) {
      console.error('Attendance sessions export failed:', error);
      setNotice(error instanceof Error ? error.message : 'تعذر تنزيل جلسات الحضور.');
    } finally {
      setAttendanceExporting(false);
    }
  };

  const printAttendanceSessions = async () => {
    if (supervisorDegree !== '1') return;
    if (attendanceExportScope === 'course' && !attendanceExportCourse) {
      setNotice('اختر المادة التي تريد طباعة جلساتها.');
      return;
    }
    if (attendanceExportScope === 'date' && !attendanceExportDate) {
      setNotice('اختر التاريخ الذي تريد طباعة جلساته.');
      return;
    }
    if (attendanceExportScope === 'session' && !attendanceExportSessionId) {
      setNotice('اختر الجلسة التي تريد طباعة كشفها.');
      return;
    }
    setAttendanceExporting(true);
    try {
      const response = await fetch('/api/supervisor/attendance-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'export',
          scope: attendanceExportScope,
          course: attendanceExportCourse,
          date: attendanceExportDate,
          sessionId: attendanceExportSessionId,
          username: supervisorUsername,
          password: supervisorPassword,
        }),
      });
      const result = await response.json() as {
        success?: boolean;
        error?: string;
        sessions?: Record<string, unknown>[];
        records?: Record<string, unknown>[];
      };
      if (!response.ok || !result.success) throw new Error(result.error || 'تعذر تجهيز كشف الحضور.');
      const sessions = (result.sessions ?? []).map(normalizeSessionRow).filter((session): session is RecentAttendanceSession => Boolean(session));
      if (!sessions.length) {
        setNotice('لا توجد جلسات محفوظة ضمن نطاق الطباعة المحدد.');
        return;
      }
      const recordsBySession = new Map<string, AttendanceSessionDetailRecord[]>();
      (result.records ?? []).forEach((rawRecord) => {
        const sessionId = normalizeText(rawRecord.session_id ?? rawRecord['معرف الجلسة']);
        if (!sessionId) return;
        const records = recordsBySession.get(sessionId) ?? [];
        records.push({
          studentId: normalizeText(rawRecord['الرقم الجامعي'] ?? rawRecord.student_id),
          studentName: normalizeText(rawRecord['اسم الطالب'] ?? rawRecord.student_name),
          status: normalizeText(rawRecord['الحالة'] ?? rawRecord.status),
          time: normalizeText(rawRecord['الوقت'] ?? rawRecord.time),
          absenceReason: normalizeText(rawRecord['تفاصيل الغياب'] ?? rawRecord['التفاصيل'] ?? rawRecord.details),
        });
        recordsBySession.set(sessionId, records);
      });
      const printWindow = window.open('', '_blank', 'width=1000,height=760');
      if (!printWindow) {
        setNotice('اسمح بالنوافذ المنبثقة ثم أعد محاولة الطباعة.');
        return;
      }
      const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (character) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
      } as Record<string, string>)[character] ?? character);
      const sessionSections = sessions.map((session) => {
        const records = (recordsBySession.get(session.id) ?? []).slice()
          .sort((first, second) => first.studentName.localeCompare(second.studentName, 'ar'));
        const present = records.filter((record) => ['حاضر', 'present'].includes(record.status.trim().toLocaleLowerCase())).length;
        const absent = records.filter((record) => ['غائب', 'absent'].includes(record.status.trim().toLocaleLowerCase())).length;
        const rows = records.map((record, index) => {
          const status = ['حاضر', 'present'].includes(record.status.trim().toLocaleLowerCase())
            ? 'حاضر'
            : ['غائب', 'absent'].includes(record.status.trim().toLocaleLowerCase()) ? 'غياب' : record.status;
          return `<tr><td>${index + 1}</td><td>${escapeHtml(record.studentName || record.studentId)}</td><td>${escapeHtml(record.studentId)}</td><td>${escapeHtml(status)}</td><td>${escapeHtml(record.time)}</td><td>${escapeHtml(record.absenceReason)}</td></tr>`;
        }).join('');
        return `<section class="session-page">
          <div class="session-meta"><span><b>المادة:</b> ${escapeHtml(session.course)}</span><span><b>الفئة:</b> ${escapeHtml(session.classValue)}</span><span><b>التاريخ:</b> ${escapeHtml(session.sessionDate)}</span><span><b>المشرف:</b> ${escapeHtml(session.supervisor)}</span></div>
          <div class="summary"><div>إجمالي الطلاب<strong>${records.length}</strong></div><div>الحضور<strong>${present}</strong></div><div>الغياب<strong>${absent}</strong></div></div>
          <table><thead><tr><th>التسلسل</th><th>اسم الطالب</th><th>الرقم الجامعي</th><th>الحالة</th><th>وقت التسجيل</th><th>تفاصيل الغياب</th></tr></thead><tbody>${rows || '<tr><td colspan="6">لا توجد سجلات لهذه الجلسة.</td></tr>'}</tbody></table>
        </section>`;
      }).join('');
      printWindow.document.open();
      printWindow.document.write(`<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>تفقدات الحضور والغياب</title><style>
        @page{size:A4 landscape;margin:12mm}*{box-sizing:border-box}body{margin:0;color:#29251d;font-family:Arial,sans-serif}header{text-align:center;border-bottom:3px solid #b99a5a;padding:8px 0 14px}header img{width:78px;height:78px;object-fit:contain}h1{margin:6px 0 2px;font-size:21px;color:#514326}header p{margin:0;color:#74684f}.session-page{page-break-after:always;margin-top:18px}.session-page:last-child{page-break-after:auto}.session-meta{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:12px}.summary{display:flex;gap:10px;margin:12px 0}.summary div{flex:1;text-align:center;border:1px solid #d9c99f;padding:8px}.summary strong{display:block;font-size:20px;color:#514326}table{width:100%;border-collapse:collapse;font-size:12px}th,td{border:1px solid #cfc7b5;padding:7px;text-align:right}th{background:#f0e8d5;color:#514326}tbody tr:nth-child(even){background:#faf8f2}footer{margin-top:18px;text-align:left;color:#74684f;font-size:11px}
      </style></head><body><header><img src="https://my-dti.netlify.app/institute-logo.png" alt="شعار المعهد"><h1>المعهد التقاني لطب الأسنان</h1><p>جامعة اللاذقية - تفقدات الحضور والغياب</p></header>${sessionSections}<footer>بوابة المعهد: ${escapeHtml('https://my-dti.netlify.app/attendance')} · تم استخراج التقرير في ${escapeHtml(new Date().toLocaleString('ar-SY'))}</footer></body></html>`);
      printWindow.document.close();
      const printWhenReady = () => {
        printWindow.focus();
        printWindow.print();
      };
      const logo = printWindow.document.querySelector('img');
      if (logo && !logo.complete) {
        logo.addEventListener('load', printWhenReady, { once: true });
        logo.addEventListener('error', printWhenReady, { once: true });
      } else {
        window.setTimeout(printWhenReady, 100);
      }
    } catch (error) {
      console.error('Attendance sessions print failed:', error);
      setNotice(error instanceof Error ? error.message : 'تعذر تجهيز كشف الطباعة.');
    } finally {
      setAttendanceExporting(false);
    }
  };

  const printSelectedAttendanceSession = () => {
    if (!selectedSessionDetails) return;
    const printWindow = window.open('', '_blank', 'width=900,height=700');
    if (!printWindow) {
      setNotice('تعذر فتح نافذة الطباعة. اسمح بالنوافذ المنبثقة ثم أعد المحاولة.');
      return;
    }

    const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (character) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    } as Record<string, string>)[character] ?? character);
    const { session, records } = selectedSessionDetails;
    const presentCount = records.filter((record) => ['حاضر', 'present'].includes(record.status.trim().toLocaleLowerCase())).length;
    const absentCount = records.filter((record) => ['غائب', 'absent'].includes(record.status.trim().toLocaleLowerCase())).length;
    const tableRows = records.length
      ? records.map((record, index) => {
        const status = ['حاضر', 'present'].includes(record.status.trim().toLocaleLowerCase())
          ? 'حاضر'
          : ['غائب', 'absent'].includes(record.status.trim().toLocaleLowerCase()) ? 'غائب' : record.status || 'غير محدد';
        return `<tr><td>${index + 1}</td><td>${escapeHtml(record.studentName || record.studentId)}</td><td>${escapeHtml(record.studentId)}</td><td>${escapeHtml(status)}</td><td>${escapeHtml(record.time)}</td><td>${escapeHtml(record.absenceReason)}</td></tr>`;
      }).join('')
      : '<tr><td colspan="6">لا توجد سجلات حضور مرتبطة بهذه الجلسة.</td></tr>';

    const printWhenReady = () => {
      printWindow.focus();
      printWindow.print();
    };
    printWindow.document.open();
    printWindow.document.write(`<!doctype html>
      <html lang="ar" dir="rtl">
        <head>
          <meta charset="utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1">
          <title>كشف حضور - ${escapeHtml(session.course)}</title>
          <style>
            @page { size: A4 landscape; margin: 12mm; }
            * { box-sizing: border-box; }
            body { margin: 0; color: #29251d; font-family: Arial, sans-serif; direction: rtl; }
            header { text-align: center; border-bottom: 3px solid #b99a5a; padding-bottom: 12px; }
            header img { width: 82px; height: 82px; object-fit: contain; }
            h1 { margin: 6px 0 2px; color: #5a4928; font-size: 20px; }
            header p { margin: 0; color: #74684f; }
            .session-info { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px 20px; margin: 16px 0; }
            .summary { display: flex; gap: 12px; margin: 12px 0 16px; }
            .summary div { flex: 1; border: 1px solid #d9c99f; border-radius: 6px; padding: 9px; text-align: center; }
            .summary strong { display: block; color: #6a5428; margin-bottom: 4px; }
            table { width: 100%; border-collapse: collapse; font-size: 12px; }
            th, td { border: 1px solid #cfc7b5; padding: 7px 6px; text-align: right; }
            th { background: #f0e8d5; color: #514326; }
            tbody tr:nth-child(even) { background: #faf8f2; }
            footer { margin-top: 20px; color: #74684f; font-size: 11px; text-align: left; }
          </style>
        </head>
        <body>
          <header>
            <img src="https://my-dti.netlify.app/institute-logo.png" alt="شعار المعهد">
            <h1>المعهد التقاني لطب الأسنان</h1>
            <p>جامعة اللاذقية - كشف حضور وغياب</p>
          </header>
          <section class="session-info">
            <div><strong>المادة:</strong> ${escapeHtml(session.course)}</div>
            <div><strong>الفئة:</strong> ${escapeHtml(session.classValue)}</div>
            <div><strong>التاريخ:</strong> ${escapeHtml(session.sessionDate)}</div>
            <div><strong>المشرف:</strong> ${escapeHtml(session.supervisor)}</div>
          </section>
          <section class="summary">
            <div><strong>عدد الطلاب المسجلين</strong>${records.length}</div>
            <div><strong>عدد الحضور</strong>${presentCount}</div>
            <div><strong>عدد الغياب</strong>${absentCount}</div>
          </section>
          <table>
            <thead><tr><th>التسلسل</th><th>اسم الطالب</th><th>الرقم الجامعي</th><th>الحالة</th><th>وقت التسجيل</th><th>تفاصيل الغياب</th></tr></thead>
            <tbody>${tableRows}</tbody>
          </table>
          <footer>تم استخراج الكشف في ${escapeHtml(new Date().toLocaleString('ar-SY'))}</footer>
        </body>
      </html>`);
    printWindow.document.close();
    const logo = printWindow.document.querySelector('img');
    if (logo && !logo.complete) {
      logo.addEventListener('load', printWhenReady, { once: true });
      logo.addEventListener('error', printWhenReady, { once: true });
    } else {
      window.setTimeout(printWhenReady, 100);
    }
  };

  const deleteAttendanceSession = async (session: RecentAttendanceSession) => {
    if (supervisorDegree !== '1') return;
    const confirmed = window.confirm(
      `هل تريد حذف جلسة ${session.course} للفئة ${session.classValue} نهائياً؟ سيتم حذف سجلات الحضور والغياب وإنذارات الغياب المرتبطة بهذه الجلسة فقط. السجلات القديمة غير المرتبطة بمعرّف الجلسة لن تُحذف.`
    );
    if (!confirmed) return;

    setLoading(true);
    try {
      const response = await fetch('/api/supervisor/attendance-session', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: session.id,
          username: supervisorUsername,
          password: supervisorPassword,
        }),
      });
      const result = await response.json() as { success?: boolean; error?: string; deletedAttendance?: number; deletedWarnings?: number };
      if (!response.ok || !result.success) {
        throw new Error(result.error || 'تعذر حذف جلسة الحضور');
      }

      writeAuditLog({
        action: 'attendance_session_deleted',
        userType: 'supervisor',
        username: supervisorUsername,
        details: {
          sessionId: session.id,
          course: session.course,
          classValue: session.classValue,
          deletedAttendance: result.deletedAttendance ?? 0,
          deletedWarnings: result.deletedWarnings ?? 0,
        },
      });
      if (activeSession?.id === session.id) {
        setActiveSession(null);
        setSessionActive(false);
        setStudents([]);
        setAttendanceData({});
        window.history.replaceState(null, '', '/attendance');
      }
      setNotice(`تم حذف الجلسة وسجلاتها المرتبطة: ${result.deletedAttendance ?? 0} سجل حضور و${result.deletedWarnings ?? 0} إنذار.`);
      await Promise.all([refreshRecentSessions(), refreshAdminData()]);
    } catch (error) {
      console.error('Attendance session deletion failed:', getSupabaseErrorText(error));
      setNotice(`تعذر حذف الجلسة: ${getSupabaseErrorText(error)}`);
    } finally {
      setLoading(false);
    }
  };

  const refreshAdminData = async () => {
    setAdminLoading(true);
    try {
      const records = await loadAdminRecords();
      setAdminAttendance(records.attendance);
      setAdminWarnings(records.warnings);
      setAdminStudentNames(records.studentNames);
      setAdminStudentYears(records.studentYears);
      setAdminStudentClasses(records.studentClasses);
      setSupervisorRecords(records.supervisors);
    } catch (error) {
      setNotice(`تعذر تحميل بيانات لوحة الإدارة: ${getSupabaseErrorText(error)}`);
    } finally {
      setAdminLoading(false);
    }
  };

  const refreshAuditLogs = async (studentId = '') => {
    const password = supervisorPassword
      || window.localStorage.getItem(rememberedSupervisorPasswordKey)
      || window.prompt('أدخل كلمة مرور المشرف للتحقق من صلاحية عرض السجلات:') || '';
    if (!password) {
      setNotice('أدخل كلمة مرور المشرف لعرض السجلات.');
      return;
    }
    if (studentId.trim()) {
      setAuditLogSearch('');
      setAuditLogUserType('all');
      setAuditLogActionType('all');
    }
    setSupervisorPassword(password);
    setAuditLogs([]);
    setAuditLogNextOffset(null);
    setAuditLogLoadedStudentId(studentId.trim());
    setAdminLoading(true);
    try {
      const result = await loadAuditLogs(supervisorUsername, password, studentId.trim());
      setAuditLogs(result.logs);
      setAuditLogNextOffset(result.nextOffset);
    } catch (error) {
      setNotice(`تعذر تحميل سجلات النظام: ${getSupabaseErrorText(error)}`);
    } finally {
      setAdminLoading(false);
    }
  };

  const loadMoreAuditLogs = async () => {
    if (auditLogNextOffset === null || auditLogsLoadingMore) return;
    const password = supervisorPassword
      || window.localStorage.getItem(rememberedSupervisorPasswordKey)
      || window.prompt('أدخل كلمة مرور المشرف للتحقق من صلاحية عرض السجلات:') || '';
    if (!password) {
      setNotice('أدخل كلمة مرور المشرف لعرض السجلات.');
      return;
    }
    setSupervisorPassword(password);
    setAuditLogsLoadingMore(true);
    try {
      const result = await loadAuditLogs(supervisorUsername, password, auditLogLoadedStudentId, auditLogNextOffset);
      setAuditLogs((current) => {
        const existingIds = new Set(current.map((log) => String(getAdminRecordValue(log, ['log_id']))));
        return [...current, ...result.logs.filter((log) => !existingIds.has(String(getAdminRecordValue(log, ['log_id']))))];
      });
      setAuditLogNextOffset(result.nextOffset);
    } catch (error) {
      setNotice(`تعذر تحميل سجلات أقدم: ${getSupabaseErrorText(error)}`);
    } finally {
      setAuditLogsLoadingMore(false);
    }
  };
  const loadStudentFeedback = async () => {
    const password = supervisorPassword || window.localStorage.getItem(rememberedSupervisorPasswordKey) || '';
    if (!supervisorUsername || !password) {
      setStudentFeedbackError('تعذر استعادة بيانات جلسة المشرف. يرجى تسجيل الدخول إلى لوحة التحكم مجددًا.');
      setStudentFeedback([]);
      return;
    }
    setStudentFeedbackLoading(true);
    setStudentFeedbackError('');
    try {
      const response = await fetch('/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'list', supervisorUsername, supervisorPassword: password }),
      });
      const result = await response.json() as { success?: boolean; error?: string; submissions?: StudentFeedback[] };
      if (!response.ok || !result.success) {
        const messages: Record<string, string> = {
          'first-degree-supervisor-required': 'عرض الشكاوى والاقتراحات متاح لمشرفي الدرجة الأولى فقط.',
          'supervisor-credentials-invalid': 'انتهت صلاحية جلسة المشرف. يرجى تسجيل الدخول مجددًا.',
          'supervisor-lookup-failed': 'تعذر التحقق من حساب المشرف حاليًا.',
          'feedback-load-failed': 'تعذر تحميل الشكاوى والاقتراحات.',
        };
        throw new Error(messages[result.error ?? ''] ?? 'تعذر تحميل الشكاوى والاقتراحات.');
      }
      setStudentFeedback(result.submissions ?? []);
    } catch (error) {
      setStudentFeedback([]);
      setStudentFeedbackError(error instanceof Error ? error.message : 'تعذر تحميل الشكاوى والاقتراحات.');
    } finally {
      setStudentFeedbackLoading(false);
    }
  };

  const deleteStudentFeedback = async (id: string) => {
    if (!window.confirm('هل تريد حذف هذه الشكوى أو الاقتراح نهائيًا؟ لا يمكن التراجع عن الحذف.')) return;
    const password = supervisorPassword || window.localStorage.getItem(rememberedSupervisorPasswordKey) || '';
    if (!supervisorUsername || !password) {
      setStudentFeedbackError('تعذر استعادة بيانات جلسة المشرف. يرجى تسجيل الدخول إلى لوحة التحكم مجددًا.');
      return;
    }

    setDeletingStudentFeedbackId(id);
    setStudentFeedbackError('');
    try {
      const response = await fetch('/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete', id, supervisorUsername, supervisorPassword: password }),
      });
      const result = await response.json() as { success?: boolean; error?: string };
      if (!response.ok || !result.success) {
        const messages: Record<string, string> = {
          'first-degree-supervisor-required': 'حذف الرسائل متاح لمشرفي الدرجة الأولى فقط.',
          'supervisor-credentials-invalid': 'انتهت صلاحية جلسة المشرف. يرجى تسجيل الدخول مجددًا.',
          'feedback-not-found': 'هذه الرسالة حُذفت مسبقًا أو لم تعد موجودة.',
          'feedback-delete-failed': 'تعذر حذف الرسالة. حاول مرة أخرى.',
        };
        throw new Error(messages[result.error ?? ''] ?? 'تعذر حذف الرسالة.');
      }
      setStudentFeedback((current) => current.filter((submission) => submission.id !== id));
    } catch (error) {
      setStudentFeedbackError(error instanceof Error ? error.message : 'تعذر حذف الرسالة.');
    } finally {
      setDeletingStudentFeedbackId('');
    }
  };

  const refreshStudentDirectory = useCallback(async () => {
    if (normalizeSupervisorDegree(supervisorDegree) !== '1') return;
    setStudentDirectoryLoading(true);
    try {
      const response = await fetch('/api/supervisor/student-operations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'list-students',
          supervisorUsername,
          supervisorPassword,
          page: studentDirectoryPage,
          pageSize: 30,
          search: studentDirectorySearch,
          className: studentClassFilter,
          year: studentYearFilter,
          section: studentSectionFilter,
        }),
      });
      const result = await response.json() as {
        success?: boolean;
        error?: string;
        message?: string;
        students?: StudentRow[];
        hasMore?: boolean;
        totalCount?: number;
      };
      if (!response.ok || !result.success) {
        throw new Error(result.message ?? result.error ?? 'تعذر تحميل قائمة الطلاب.');
      }
      const totalCount = result.totalCount;
      if (typeof totalCount !== 'number' || !Number.isSafeInteger(totalCount) || totalCount < 0) {
        throw new Error('تعذر تحميل العدد الإجمالي للطلاب.');
      }
      setStudentDirectory(Array.isArray(result.students) ? result.students : []);
      setStudentDirectoryHasMore(result.hasMore === true);
      setStudentDirectoryTotalCount(totalCount);
    } catch (error) {
      setNotice(`تعذر تحميل بيانات الطلاب: ${getSupabaseErrorText(error)}`);
    } finally {
      setStudentDirectoryLoading(false);
    }
  }, [
    studentClassFilter,
    studentDirectoryPage,
    studentDirectorySearch,
    studentSectionFilter,
    studentYearFilter,
    supervisorDegree,
    supervisorPassword,
    supervisorUsername,
  ]);

  const openStudentWarning = (target: StudentWarningTarget) => {
    setStudentWarningReason('');
    setStudentWarningDetails('');
    setStudentWarningTarget(target);
  };

  const closeStudentWarning = () => {
    if (studentWarningSaving) return;
    setStudentWarningTarget(null);
    setStudentWarningReason('');
    setStudentWarningDetails('');
  };

  const submitStudentWarning = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!studentWarningTarget || studentWarningSaving) return;
    const reason = studentWarningReason.trim();
    if (!reason) {
      setNotice('اكتب سبب الإنذار أولاً.');
      return;
    }
    if (studentWarningTarget.type === 'class' && (!studentWarningTarget.className || !studentWarningTarget.year)) {
      setNotice('اختر السنة والفئة لإرسال الإنذار.');
      return;
    }
    if (studentWarningTarget.type === 'class'
      && !window.confirm(`سيتم تسجيل هذا الإنذار لجميع طلاب فئة ${studentWarningTarget.className} للسنة ${studentWarningTarget.year}. هل تريد المتابعة؟`)) {
      return;
    }

    setStudentWarningSaving(true);
    try {
      const response = await fetch('/api/supervisor/student-operations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({
          action: 'issue-warning',
          supervisorUsername,
          supervisorPassword,
          targetType: studentWarningTarget.type,
          studentId: studentWarningTarget.studentId,
          className: studentWarningTarget.className,
          year: studentWarningTarget.year,
          reason,
          details: studentWarningDetails.trim(),
        }),
      });
      const result = await response.json() as { success?: boolean; error?: string; message?: string; recipientCount?: number };
      if (!response.ok || !result.success) {
        const messages: Record<string, string> = {
          'first-degree-supervisor-required': 'إضافة الإنذارات متاحة لمشرفي الدرجة الأولى فقط.',
          'supervisor-credentials-invalid': 'انتهت صلاحية جلسة المشرف. سجّل الدخول مجدداً.',
          'warning-recipients-not-found': 'لم يتم العثور على طلاب مطابقين للفئة المحددة.',
        };
        throw new Error(result.message ?? messages[result.error ?? ''] ?? result.error ?? 'تعذر إضافة الإنذار.');
      }

      const recipientCount = Number(result.recipientCount ?? 0);
      setNotice(studentWarningTarget.type === 'student'
        ? `تمت إضافة الإنذار للطالب ${studentWarningTarget.studentName || studentWarningTarget.studentId}.`
        : `تمت إضافة الإنذار إلى ${recipientCount} طالب في الفئة المحددة.`);
      setStudentWarningTarget(null);
      setStudentWarningReason('');
      setStudentWarningDetails('');
    } catch (error) {
      console.error('[student-warning] create failed:', error);
      setNotice(error instanceof Error ? error.message : 'تعذر إضافة الإنذار.');
    } finally {
      setStudentWarningSaving(false);
    }
  };

  const exportFilteredStudents = async () => {
    const selectedColumns = Object.entries(studentExportColumns).filter(([, selected]) => selected);
    if (!selectedColumns.length) {
      setNotice('اختر عمودًا واحدًا على الأقل للتصدير.');
      return;
    }
    setStudentExporting(true);
    try {
      const response = await fetch('/api/supervisor/student-operations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'list-students',
          supervisorUsername,
          supervisorPassword,
          exportAll: true,
          search: studentDirectorySearch,
          className: studentClassFilter,
          year: studentYearFilter,
          section: studentSectionFilter,
        }),
      });
      const result = await response.json() as { success?: boolean; error?: string; message?: string; students?: StudentRow[] };
      if (!response.ok || !result.success) throw new Error(result.message ?? result.error ?? 'تعذر تجهيز ملف Excel.');

      const ExcelJS = await import('exceljs');
      const workbook = new ExcelJS.Workbook();
      workbook.creator = 'بوابة المعهد التقاني لطب الأسنان';
      workbook.created = new Date();
      const worksheet = workbook.addWorksheet('قائمة الطلاب', {
        views: [{ state: 'frozen', ySplit: 1, rightToLeft: true }],
        pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1 },
      });

      const columnDefinitions: Record<keyof typeof studentExportColumns, { header: string; key: string; width: number }> = {
        studentId: { header: 'الرقم الجامعي', key: 'studentId', width: 18 },
        fullName: { header: 'اسم الطالب', key: 'fullName', width: 24 },
        fatherName: { header: 'اسم الأب', key: 'fatherName', width: 20 },
        surname: { header: 'الكنية', key: 'surname', width: 20 },
        section: { header: 'القسم', key: 'section', width: 24 },
        className: { header: 'الفئة', key: 'className', width: 14 },
        year: { header: 'السنة الدراسية', key: 'year', width: 16 },
        phone: { header: 'رقم الهاتف', key: 'phone', width: 20 },
        email: { header: 'البريد الإلكتروني', key: 'email', width: 28 },
        registrationType: { header: 'نوع التسجيل', key: 'registrationType', width: 18 },
        note: { header: 'ملاحظة', key: 'note', width: 35 },
        telegramChatId: { header: 'Chat ID تلجرام', key: 'telegramChatId', width: 20 },
      };
      worksheet.columns = selectedColumns.map(([key]) => columnDefinitions[key as keyof typeof studentExportColumns]);
      const getValue = (student: StudentRow, key: keyof typeof studentExportColumns) => {
        if (key === 'studentId') return String(student['الرقم الجامعي'] ?? student.id ?? '').trim();
        if (key === 'fullName') return String(student['اسم الطالب'] ?? '').trim();
        if (key === 'fatherName') return String(student['اسم الاب'] ?? '').trim();
        if (key === 'surname') return String(student['الكنية'] ?? '').trim();
        if (key === 'section') return String(student['القسم'] ?? '').trim();
        if (key === 'className') return String(student['الفئة'] ?? '').trim() || 'بدون فئة';
        if (key === 'year') return String(student['السنه الدراسية'] ?? '').trim();
        if (key === 'phone') return String(student['رقم الهاتف'] ?? '').trim();
        if (key === 'email') return String(student['البريد الإلكتروني'] ?? '').trim();
        if (key === 'registrationType') return String(student['نوع التسجيل'] ?? '').trim();
        if (key === 'note') return String(student['ملاحظة'] ?? '').trim();
        return String(student.telegram_chat_id ?? student['telegram_chat_id'] ?? '').trim();
      };
      for (const student of result.students ?? []) {
        worksheet.addRow(Object.fromEntries(selectedColumns.map(([key]) =>
          [columnDefinitions[key as keyof typeof studentExportColumns].key, getValue(student, key as keyof typeof studentExportColumns)]
        )));
      }

      worksheet.getRow(1).height = 30;
      worksheet.getRow(1).eachCell((cell) => {
        cell.font = { name: 'Arial', size: 12, bold: true, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F766E' } };
        cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      });
      worksheet.eachRow((row, rowNumber) => {
        if (rowNumber === 1) return;
        row.height = 24;
        row.eachCell((cell) => {
          cell.alignment = { horizontal: 'right', vertical: 'middle', wrapText: true };
        });
      });
      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `قائمة-الطلاب-${new Date().toISOString().slice(0, 10)}.xlsx`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice(`تم تنزيل Excel بجميع ${result.students?.length ?? 0} طالب مطابَق للتصفية.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'تعذر تنزيل قائمة الطلاب.');
    } finally {
      setStudentExporting(false);
    }
  };

  const refreshTeacherAccounts = useCallback(async () => {
    setTeacherAccountLoading(true);
    setTeacherAccountNotice('');
    setTeacherAccountNoticeType('success');
    try {
      const response = await fetch('/api/teacher-portal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'list-accounts',
          supervisorUsername,
          supervisorPassword,
        }),
      });
      const result = await response.json() as {
        success?: boolean;
        error?: string;
        teachers?: Array<{ id: string; teacher_name: string; subjects: string[]; is_active: boolean; login_username?: string | null }>;
      };
      if (!response.ok || !result.success) throw new Error(teacherAccountErrorText(result.error ?? ''));
      const rows = result.teachers ?? [];
      setTeacherAccountRows(rows as AdminRecord[]);
      setTeacherAccountDrafts(Object.fromEntries(rows.map((teacher) => [
        teacher.id,
        {
          name: teacher.teacher_name,
          username: teacher.login_username ?? '',
          password: '',
          isActive: teacher.is_active,
        },
      ])));
      setSelectedTeacherAccountId((current) => rows.some((teacher) => teacher.id === current) ? current : rows[0]?.id ?? '');
    } catch (error) {
      setTeacherAccountNoticeType('error');
      setTeacherAccountNotice(error instanceof Error ? error.message : 'تعذر تحميل حسابات المدرسين.');
    } finally {
      setTeacherAccountLoading(false);
    }
  }, [supervisorUsername, supervisorPassword]);

  const saveTeacherAccount = async (teacherId: string) => {
    const draft = teacherAccountDrafts[teacherId];
    if (!draft) return;
    setSavingTeacherAccountId(teacherId);
    setTeacherAccountNotice('');
    setTeacherAccountNoticeType('success');
    try {
      const response = await fetch('/api/teacher-portal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'set-account',
          supervisorUsername,
          supervisorPassword,
          teacherId,
          teacherName: draft.name.trim(),
          loginUsername: draft.username.trim(),
          newPassword: draft.password,
          isActive: draft.isActive,
        }),
      });
      const result = await response.json() as {
        success?: boolean;
        error?: string;
        teacher?: { id: string; teacher_name: string; subjects: string[]; is_active: boolean; login_username?: string | null };
      };
      if (!response.ok || !result.success || !result.teacher) throw new Error(teacherAccountErrorText(result.error ?? ''));
      const savedTeacher = result.teacher;
      writeAuditLog({
        action: 'teacher_account_updated',
        userType: 'supervisor',
        username: supervisorUsername,
        fullName: supervisorUsername,
        details: {
          teacherId: savedTeacher.id,
          teacherName: savedTeacher.teacher_name,
          loginUsername: savedTeacher.login_username,
          isActive: savedTeacher.is_active,
          passwordChanged: Boolean(draft.password),
        },
      });
      setTeacherAccountRows((current) => current.map((row) => String(row.id) === teacherId ? savedTeacher as AdminRecord : row));
      setTeacherAccountDrafts((current) => ({
        ...current,
        [teacherId]: {
          name: savedTeacher.teacher_name,
          username: savedTeacher.login_username ?? draft.username,
          password: '',
          isActive: savedTeacher.is_active,
        },
      }));
      setTeacherAccountNoticeType('success');
      setTeacherAccountNotice(`تم تحديث بيانات ${savedTeacher.teacher_name} وحساب دخوله.`);
    } catch (error) {
      setTeacherAccountNoticeType('error');
      setTeacherAccountNotice(error instanceof Error ? error.message : 'تعذر حفظ حساب المدرس.');
    } finally {
      setSavingTeacherAccountId('');
    }
  };

  const createTeacherAccount = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSavingTeacherAccountId('new');
    setTeacherAccountNotice('');
    setTeacherAccountNoticeType('success');
    try {
      const response = await fetch('/api/teacher-portal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'set-account',
          supervisorUsername,
          supervisorPassword,
          teacherName: newTeacherAccountDraft.name.trim(),
          loginUsername: newTeacherAccountDraft.username.trim(),
          newPassword: newTeacherAccountDraft.password,
          isActive: newTeacherAccountDraft.isActive,
        }),
      });
      const result = await response.json() as {
        success?: boolean;
        error?: string;
        teacher?: { id: string; teacher_name: string; subjects: string[]; is_active: boolean; login_username?: string | null };
      };
      if (!response.ok || !result.success || !result.teacher) throw new Error(teacherAccountErrorText(result.error ?? ''));
      const createdTeacher = result.teacher;
      writeAuditLog({
        action: 'teacher_account_created',
        userType: 'supervisor',
        username: supervisorUsername,
        fullName: supervisorUsername,
        details: {
          teacherId: createdTeacher.id,
          teacherName: createdTeacher.teacher_name,
          loginUsername: createdTeacher.login_username,
          isActive: createdTeacher.is_active,
          passwordSet: true,
        },
      });
      setTeacherAccountRows((current) => [...current, createdTeacher as AdminRecord]);
      setSelectedTeacherAccountId(createdTeacher.id);
      setTeacherAccountDrafts((current) => ({
        ...current,
        [createdTeacher.id]: {
          name: createdTeacher.teacher_name,
          username: createdTeacher.login_username ?? '',
          password: '',
          isActive: createdTeacher.is_active,
        },
      }));
      setNewTeacherAccountDraft({ name: '', username: '', password: '', isActive: true });
      setCreatingTeacherAccount(false);
      setTeacherAccountNoticeType('success');
      setTeacherAccountNotice(`تم إنشاء حساب المدرس ${createdTeacher.teacher_name}.`);
    } catch (error) {
      setTeacherAccountNoticeType('error');
      setTeacherAccountNotice(error instanceof Error ? error.message : 'تعذر إنشاء حساب المدرس.');
    } finally {
      setSavingTeacherAccountId('');
    }
  };

  const academicManagementRequest = useCallback(async (payload: Record<string, unknown>) => {
    const response = await fetch('/api/supervisor/academic-management', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, supervisorUsername, supervisorPassword }),
    });
    const result = await response.json() as {
      success?: boolean;
      error?: string;
      message?: string;
      code?: string;
      teachers?: AcademicTeacher[];
      grades?: AcademicTeacherGrade[];
      subjects?: AcademicSubject[];
      classes?: AcademicClass[];
      schedule?: AcademicScheduleItem[];
      students?: AcademicStudent[];
      statuses?: AcademicStudentSubjectStatus[];
    };
    if (!response.ok || !result.success) {
      const messages: Record<string, string> = {
        'academic-management-server-key-missing': 'يجب إعداد مفتاح الخادم SUPABASE_SERVICE_ROLE_KEY.',
        'supervisor-credentials-invalid': 'تعذر التحقق من صلاحية المشرف.',
        'supervisor-lookup-failed': 'تعذر التحقق من حساب المشرف أو الدعم.',
        'academic-management-load-failed': 'تعذر تحميل المدرسين والفئات والبرنامج. تأكد من تشغيل ملف supabase-academic-management.sql.',
        'attendance-options-load-failed': 'تعذر تحميل المواد والفئات المسجلة. تحقق من إعداد الإدارة الأكاديمية.',
        'teacher-grades-load-failed': 'تعذر تحميل العلامات التي أدخلها المدرس. تحقق من إعداد جداول العلامات.',
        'teacher-grades-teacher-load-failed': 'تعذر التحقق من بيانات المدرس.',
        'teacher-grades-subjects-load-failed': 'تعذر تحميل مواد علامات المدرس.',
        'teacher-grades-students-load-failed': 'تعذر تحميل أسماء الطلاب المرتبطة بالعلامات.',
        'invalid-teacher': 'تعذر تحديد المدرس المطلوب.',
        'teacher-not-found': 'المدرس المطلوب غير موجود.',
        'subject-assignment-required': 'عيّن المادة لمدرس قبل إضافتها إلى البرنامج.',
        'class-in-use': 'لا يمكن حذف الفئة أو تغيير اسمها/سنتها ما دام فيها طلاب أو مواعيد برنامج.',
        'invalid-teacher-account': 'اسم المستخدم يجب أن يكون 3 محارف على الأقل وكلمة المرور 8 محارف على الأقل.',
      };
      const friendlyMessage = messages[result.error ?? ''];
      const detail = result.message ? `\nالتفاصيل: ${result.message}${result.code ? ` (${result.code})` : ''}` : '';
      throw new Error(`${friendlyMessage ?? `تعذر تنفيذ العملية (${result.error ?? 'unknown'}).`}${detail}`);
    }
    if (payload.action !== 'list') {
      const safeDetails = Object.fromEntries(
        Object.entries(payload).filter(([key]) => !/password|secret|token/i.test(key))
      );
      writeAuditLog({
        action: `academic_${String(payload.action ?? 'updated')}`,
        userType: 'supervisor',
        username: supervisorUsername,
        fullName: supervisorUsername,
        details: safeDetails,
      });
    }
    return result;
  }, [supervisorUsername, supervisorPassword]);

  const refreshAcademicManagement = useCallback(async () => {
    setAcademicManagementLoading(true);
    setAcademicManagementNotice('');
    try {
      const isAcademicAdmin = supervisorDegree === '1';
      const result = await academicManagementRequest({ action: isAcademicAdmin ? 'list' : 'attendance-options' });
      setAcademicTeachers(result.teachers ?? []);
      setAcademicSubjects(result.subjects ?? []);
      setAcademicClasses(result.classes ?? []);
      setAcademicSchedule(result.schedule ?? []);
      setAcademicStudents(result.students ?? []);
      setAcademicStudentStatuses(result.statuses ?? []);
      setAcademicManagementNoticeType('success');
      const yearSubjects = (result.subjects ?? []).filter((item) => item.student_year === selectedYear);
      const yearClasses = (result.classes ?? []).filter((item) => item.student_year === selectedYear);
      setSelectedCourse((current) => yearSubjects.some((item) => item.name === current) ? current : yearSubjects[0]?.name ?? '');
      setSelectedClass((current) => yearClasses.some((item) => item.name === current) ? current : yearClasses[0]?.name ?? '');
      setAcademicManagementLoaded(true);
    } catch (error) {
      setAcademicManagementNoticeType('error');
      setAcademicManagementNotice(error instanceof Error ? error.message : 'تعذر تحميل البيانات الأكاديمية.');
      setAcademicSubjects([]);
      setAcademicClasses([]);
      setAcademicManagementLoaded(false);
      return false;
    } finally {
      setAcademicManagementLoading(false);
    }
    return true;
  }, [academicManagementRequest, selectedYear, supervisorDegree]);

  const toggleTeacherGrades = async (teacherId: string) => {
    if (expandedTeacherGradesId === teacherId) {
      setExpandedTeacherGradesId('');
      return;
    }
    setExpandedTeacherGradesId(teacherId);
    if (Object.prototype.hasOwnProperty.call(teacherGradesById, teacherId)) return;
    setLoadingTeacherGradesId(teacherId);
    setAcademicManagementNotice('');
    try {
      const result = await academicManagementRequest({ action: 'teacher-grades', teacherId });
      setTeacherGradesById((current) => ({ ...current, [teacherId]: result.grades ?? [] }));
    } catch (error) {
      setExpandedTeacherGradesId('');
      setAcademicManagementNoticeType('error');
      setAcademicManagementNotice(error instanceof Error ? error.message : 'تعذر تحميل علامات المدرس.');
    } finally {
      setLoadingTeacherGradesId('');
    }
  };

  const runAcademicAction = async (payload: Record<string, unknown>, successMessage: string) => {
    setAcademicManagementSaving(true);
    setAcademicManagementNotice('');
    try {
      await academicManagementRequest(payload);
      if (!await refreshAcademicManagement()) return false;
      setAcademicManagementNoticeType('success');
      setAcademicManagementNotice(successMessage);
      return true;
    } catch (error) {
      setAcademicManagementNoticeType('error');
      setAcademicManagementNotice(error instanceof Error ? error.message : 'تعذر حفظ التغييرات.');
      return false;
    } finally {
      setAcademicManagementSaving(false);
    }
  };

  const saveAcademicTeacher = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (await runAcademicAction({
      action: 'save-teacher',
      id: teacherDraft.id || undefined,
      teacherName: teacherDraft.name,
      loginUsername: teacherDraft.username,
      newPassword: teacherDraft.password,
      isActive: teacherDraft.isActive,
    }, teacherDraft.id ? 'تم حفظ بيانات المدرس.' : 'تم إنشاء حساب المدرس بنجاح.')) {
      setTeacherDraft({ id: '', name: '', username: '', password: '', isActive: true });
    }
  };

  const saveAcademicSubject = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (await runAcademicAction({
      action: 'save-subject',
      id: subjectDraft.id || undefined,
      name: subjectDraft.name,
      studentYear: subjectDraft.studentYear,
      teacherId: subjectDraft.teacherId,
    }, 'تم حفظ المادة وربطها بالمدرس والسنة.')) {
      setSubjectDraft({ id: '', name: '', studentYear: 'أولى', teacherId: '' });
    }
  };

  const saveAcademicStudentStatus = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const score = studentStatusDraft.previousCourseworkScore.trim();
    await runAcademicAction({
      action: 'save-student-subject-status',
      studentId: studentStatusDraft.studentId,
      subjectId: studentStatusDraft.subjectId,
      status: studentStatusDraft.status,
      hasPreviousCoursework: studentStatusDraft.hasPreviousCoursework,
      previousCourseworkScore: studentStatusDraft.hasPreviousCoursework && score ? Number(score) : null,
    }, 'تم حفظ حالة الطالب في المادة.');
  };

  const saveAcademicClass = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (await runAcademicAction({
      action: 'save-class',
      id: classDraft.id || undefined,
      name: classDraft.name,
      studentYear: classDraft.studentYear,
      capacity: classDraft.capacity,
    }, 'تم حفظ الفئة.')) {
      setClassDraft({ id: '', name: '', studentYear: 'أولى', capacity: '' });
    }
  };

  const saveAcademicSchedule = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (await runAcademicAction({
      action: 'save-schedule',
      id: scheduleDraft.id || undefined,
      studentYear: scheduleDraft.studentYear,
      subject: scheduleDraft.subject,
      teacherId: scheduleDraft.teacherId,
      day: scheduleDraft.day,
      startTime: scheduleDraft.startTime,
      endTime: scheduleDraft.endTime,
      type: scheduleDraft.type,
      location: scheduleDraft.location,
      groupName: scheduleDraft.groupName,
    }, 'تم حفظ موعد البرنامج.')) {
      setScheduleDraft((current) => ({ ...current, id: '', startTime: '', endTime: '', location: '', groupName: '' }));
    }
  };

  const handleOpenStudentEditor = (student: StudentRow) => {
    const selectedStudentId = getStudentIdentifier(student);
    if (!selectedStudentId) {
      const fallbackId = Object.entries(student).find(([key, value]) => {
        if (value === undefined || value === null || String(value).trim() === '') return false;
        return /(?:رقم|id|student)/i.test(key);
      });

      const fallbackValue = fallbackId ? String(fallbackId[1]).trim() : '';
      if (!fallbackValue) {
        setNotice('هذا الطالب لا يحتوي على معرف صالح للتعديل.');
        return;
      }

      setEditingStudentId(fallbackValue);
      setEditingStudentDraft(buildStudentEditDraft({ ...student, ['الرقم الجامعي']: fallbackValue }));
      return;
    }

    setEditingStudentId(selectedStudentId);
    setEditingStudentDraft(buildStudentEditDraft(student));
  };

  const saveEditedStudent = async () => {
    if (!editingStudentId) return;
    const newStudentPassword = String(editingStudentDraft['كلمة السر'] ?? '').trim();
    if (newStudentPassword && newStudentPassword.length < 6) {
      setNotice('كلمة المرور الجديدة يجب ألا تقل عن 6 محارف.');
      return;
    }

    const draftCopy: Record<string, string> = {
      ...editingStudentDraft,
      'القسم': String(editingStudentDraft['القسم'] ?? defaultStudentSection).trim() || defaultStudentSection,
    };

    const validationError = getStudentValidationError(draftCopy);
    if (validationError) {
      setNotice(validationError);
      return;
    }

    const normalizedDraft: Record<string, string> = normalizeStudentDraftValues(draftCopy);
    normalizedDraft['القسم'] = defaultStudentSection;

    const payload: Record<string, string> = {};
    const editableFields = [
      'الرقم الجامعي',
      'كلمة السر',
      'اسم الطالب',
      'اسم الاب',
      'الكنية',
      'القسم',
      'الفئة',
      'السنه الدراسية',
      'رقم الهاتف',
      'البريد الإلكتروني',
      'نوع التسجيل',
      'ملاحظة',
    ];

    editableFields.forEach((field) => {
      if (normalizedDraft[field] !== undefined) {
        const value = String(normalizedDraft[field] ?? '').trim();
        if (value !== '' || field === 'الفئة') payload[field] = value;
      }
    });

    if (!Object.keys(payload).length) {
      setNotice('لا توجد بيانات جديدة لتحديثها');
      return;
    }

    const nextStudentId = String(normalizedDraft['الرقم الجامعي'] ?? editingStudentId).trim();
    if (!nextStudentId) {
      setNotice('لا يوجد رقم جامعي صالح لتحديث الطالب');
      return;
    }

    const cleanPayload = Object.fromEntries(
      Object.entries(payload).filter(([field, value]) => field === 'الفئة' || (value !== undefined && value !== null && value !== ''))
    ) as Record<string, string>;
    const originalStudent = studentDirectory.find((student) => getStudentIdentifier(student) === editingStudentId);
    const originalIdKey = originalStudent?.['الرقم الجامعي'] !== undefined
      ? 'الرقم الجامعي'
      : originalStudent?.student_id !== undefined
        ? 'student_id'
        : originalStudent?.studentId !== undefined
          ? 'studentId'
          : 'id';
    const originalIdValue = String(originalStudent?.[originalIdKey as keyof StudentRow] ?? editingStudentId).trim();
    if (!originalIdValue) {
      setNotice('لا يوجد معرّف أصلي صالح لتحديث الطالب');
      return;
    }
    const changedFields = editableFields.filter((field) => {
      const oldValue = String(originalStudent?.[field as keyof StudentRow] ?? '').trim();
      const newValue = String(cleanPayload[field] ?? '').trim();
      return oldValue !== newValue;
    });
    const passwordChanged = changedFields.includes('كلمة السر');
    const classChanged = changedFields.includes('الفئة');
    const changedAt = classChanged ? new Date().toISOString() : '';
    if (classChanged) cleanPayload['تاريخ_تغيير_الفئة'] = changedAt;

    console.log('[attendance][student-update] payload', Object.fromEntries(
      Object.entries(cleanPayload).filter(([field]) => !/password|كلمة السر/i.test(field))
    ));

    const { data, error } = await supabase
      .from('students')
      .update(cleanPayload)
      .eq(originalIdKey, originalIdValue)
      .select('"الرقم الجامعي"');

    if (error) {
      console.error('Supabase Error Detail:', error);
      console.error('[attendance][student-update] failed field names', Object.keys(cleanPayload).filter((field) => !/password|كلمة السر/i.test(field)));

      if (isDuplicateStudentIdError(error)) {
        setNotice('الرقم الجامعي موجود مسبقاً، يرجى استخدام رقم جامعي آخر أو تعديل بيانات الطالب الحالي.');
        return;
      }

      setNotice(`تعذر تحديث بيانات الطالب: ${getSupabaseErrorText(error)}`);
      return;
    }

    if (!data || data.length === 0) {
      setNotice('لم يتم العثور على سجل الطالب لتحديثه. أعد تحميل قائمة الطلاب وحاول مرة أخرى.');
      return;
    }

    let auditFailed = false;
    try {
      await writeAuditLogAndWait({
        action: classChanged ? 'student_class_changed' : 'student_updated_by_supervisor',
        userType: 'supervisor',
        username: supervisorUsername,
        fullName: supervisorUsername,
        details: {
          studentId: nextStudentId,
          studentName: getFullStudentName(originalStudent ?? {}),
          changedFields: changedFields.filter((field) => !/كلمة السر|password/i.test(field)),
          classBefore: originalStudent?.['الفئة'],
          classAfter: cleanPayload['الفئة'] ?? originalStudent?.['الفئة'],
          ...(classChanged ? {
            previousClass: originalStudent?.['الفئة'],
            nextClass: cleanPayload['الفئة'],
            changedAt,
          } : {}),
        },
      });
    } catch (error) {
      auditFailed = true;
      console.error('[attendance][student-update] audit log failed:', error);
    }
    setNotice(auditFailed
      ? 'تم تحديث بيانات الطالب، لكن تعذر حفظ العملية في سجل النظام؛ يرجى إبلاغ الإدارة التقنية.'
      : passwordChanged ? 'تم تحديث بيانات الطالب وكلمة المرور الجديدة بنجاح.'
        : 'تم تحديث بيانات الطالب بنجاح');
    setEditingStudentId('');
    setEditingStudentDraft({});
    setShowEditingStudentPassword(false);
    await refreshStudentDirectory();

    const updatedEmail = String(cleanPayload['البريد الإلكتروني'] ?? originalStudent?.['البريد الإلكتروني'] ?? '').trim();
    if (updatedEmail && changedFields.length) {
      const changes = changedFields.filter((field) => !/كلمة السر|password/i.test(field)).map((field) => {
        const oldValue = String(originalStudent?.[field as keyof StudentRow] ?? 'غير محدد').trim() || 'غير محدد';
        const newValue = String(cleanPayload[field] ?? 'غير محدد').trim() || 'غير محدد';
        return `- ${field}: من «${oldValue}» إلى «${newValue}»`;
      }).join('\n');
      void fetch('/api/supervisor/student-message', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: updatedEmail,
          studentName: getFullStudentName(originalStudent ?? {}),
          studentId: cleanPayload['الرقم الجامعي'] ?? editingStudentId,
          studentYear: cleanPayload['السنه الدراسية'] ?? originalStudent?.['السنه الدراسية'],
          studentClass: cleanPayload['الفئة'] ?? originalStudent?.['الفئة'],
          message: `تم تعديل بياناتك بواسطة نظام الإدارة:\n${changes}`,
        }),
      }).catch((error) => console.error('Student update email failed:', error));
    }
  };

  const deleteStudentAccount = async (student: StudentRow) => {
    const studentId = getStudentIdentifier(student);
    if (!studentId) {
      setNotice('هذا الطالب لا يحتوي على رقم جامعي صالح للحذف.');
      return;
    }

    const studentName = getStudentDisplayName(student);
    if (!window.confirm(`هل تريد حذف حساب الطالب ${studentName} (${studentId}) نهائياً؟`)) return;

    setDeletingStudentId(studentId);
    try {
      const response = await fetch('/api/supervisor/student-operations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'delete-student',
          supervisorUsername,
          supervisorPassword,
          studentId,
        }),
      });
      const result = await response.json() as { success?: boolean; error?: string; message?: string };
      if (!response.ok || !result.success) {
        const errorMessages: Record<string, string> = {
          'supervisor-credentials-required': 'انتهت صلاحية جلسة المشرف؛ سجّل الدخول مجدداً.',
          'supervisor-credentials-invalid': 'تعذر التحقق من بيانات المشرف؛ سجّل الدخول مجدداً.',
          'first-degree-supervisor-required': 'حذف حساب الطالب متاح لمشرفي الدرجة الأولى فقط.',
          'student-not-found': 'حساب الطالب غير موجود أو تم حذفه مسبقاً.',
          'student-delete-failed': 'تعذر حذف حساب الطالب من قاعدة البيانات.',
        };
        throw new Error(errorMessages[result.error ?? ''] ?? result.message ?? 'تعذر حذف حساب الطالب.');
      }

      if (editingStudentId === studentId) {
        setEditingStudentId('');
        setEditingStudentDraft({});
      }
      setNotice(`تم حذف حساب الطالب ${studentName} (${studentId}).`);
      await refreshStudentDirectory();
    } catch (error) {
      setNotice(`تعذر حذف حساب الطالب: ${getSupabaseErrorText(error)}`);
    } finally {
      setDeletingStudentId('');
    }
  };

  const openStudentFile = async (student: StudentRow) => {
    const studentId = getStudentIdentifier(student);
    if (!studentId) {
      setNotice('هذا الطالب لا يحتوي على رقم جامعي صالح لعرض ملفه.');
      return;
    }

    setSelectedStudentFile(student);
    setStudentFileGrades(null);
    setStudentFileGradesError('');
    setStudentFileGradesLoading(true);
    try {
      const response = await fetch('/api/supervisor/student-operations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'student-grades',
          supervisorUsername,
          supervisorPassword,
          studentId,
        }),
      });
      const result = await response.json() as {
        success?: boolean;
        error?: string;
        message?: string;
        grades?: SupervisorStudentGrade[];
      };
      if (!response.ok || !result.success) {
        const errorMessages: Record<string, string> = {
          'supervisor-credentials-required': 'انتهت صلاحية جلسة المشرف؛ سجّل الدخول مجدداً.',
          'supervisor-lookup-failed': 'تعذر التحقق من صلاحية المشرف. حاول مجدداً.',
          'degree-four-supervisor-required': 'لا تملك صلاحية عرض نتائج هذا الطالب.',
          'student-grades-load-failed': 'تعذر تحميل النتائج المنشورة للطالب.',
        };
        throw new Error(errorMessages[result.error ?? ''] ?? result.message ?? 'تعذر تحميل نتائج الطالب.');
      }
      setStudentFileGrades(Array.isArray(result.grades) ? result.grades : []);
    } catch (error) {
      setStudentFileGradesError(getSupabaseErrorText(error));
    } finally {
      setStudentFileGradesLoading(false);
    }
  };

  const createStudentAccount = async () => {
    const draft: Record<string, string> = {
      ...newStudentForm,
      'القسم': defaultStudentSection,
    };

    const canAssignClass = supervisorDegree === '2';
    const validationError = getStudentValidationError(draft);
    if (validationError) {
      setNotice(validationError);
      return;
    }

    const normalizedDraft: Record<string, string> = normalizeStudentDraftValues(draft);
    normalizedDraft['القسم'] = defaultStudentSection;

    const chosenClass = normalizeStudentClassValue(String(normalizedDraft['الفئة'] ?? ''));
    if (chosenClass && canAssignClass) {
      const classSummary = await getClassAvailabilityOptions();
      const seatInfo = classSummary.find((item) => item.name === chosenClass);
      if (seatInfo && typeof seatInfo.available === 'number' && seatInfo.available <= 0) {
        setNotice(`لا توجد مقاعد متاحة في الفئة ${chosenClass} الآن.`);
        return;
      }
    }

    const payload: Record<string, string> = {
      'الرقم الجامعي': String(normalizedDraft['الرقم الجامعي'] ?? '').trim(),
      'كلمة السر': String(normalizedDraft['كلمة السر'] ?? '').trim() || '123456',
      'اسم الطالب': String(normalizedDraft['اسم الطالب'] ?? '').trim(),
      'اسم الاب': String(normalizedDraft['اسم الاب'] ?? '').trim(),
      'الكنية': String(normalizedDraft['الكنية'] ?? '').trim(),
      'القسم': defaultStudentSection,
      'السنه الدراسية': String(normalizedDraft['السنه الدراسية'] ?? '').trim(),
      'رقم الهاتف': String(normalizedDraft['رقم الهاتف'] ?? '').trim(),
      'البريد الإلكتروني': String(normalizedDraft['البريد الإلكتروني'] ?? '').trim(),
      'نوع التسجيل': String(normalizedDraft['نوع التسجيل'] ?? 'جديد').trim() || 'جديد',
      'ملاحظة': String(normalizedDraft['ملاحظة'] ?? '').trim(),
    };

    if (chosenClass) {
      payload['الفئة'] = chosenClass;
    }

    const canCreateAccount = supervisorDegree === '1' && supervisorFeatures.includes('create_student');
    if (!canCreateAccount) {
      setNotice('لا توجد صلاحية لإنشاء حساب طالب في هذا المستوى.');
      return;
    }

    try {
      const response = await fetch('/api/student-accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          supervisorUsername,
          supervisorPassword,
          student: payload,
        }),
      });
      const result = await response.json() as { success?: boolean; error?: string; code?: string; detail?: string };
      const error = !response.ok || !result.success
        ? {
          message: result.error ? studentAccountErrorText(result.error) : 'تعذر إنشاء حساب الطالب.',
          code: result.code,
          detail: result.detail,
        }
        : null;
      if (error) {
        console.error('Supabase Error Detail:', error);

        if (isDuplicateStudentIdError(error)) {
          setNotice('الرقم الجامعي موجود مسبقاً، يرجى استخدام رقم جامعي آخر أو تعديل بيانات الطالب الحالي.');
          return;
        }

        setNotice(`تعذر إنشاء حساب الطالب: ${error.message}${error.detail ? ` (${error.detail})` : ''}`);
        return;
      }

      const createdStudentName = [
        payload['اسم الطالب'],
        payload['اسم الاب'],
        payload['الكنية'],
      ].filter(Boolean).join(' ');
      writeAuditLog({
        action: 'student_created_by_supervisor',
        userType: 'supervisor',
        username: supervisorUsername,
        fullName: supervisorUsername,
        details: {
          studentId: payload['الرقم الجامعي'],
          studentName: createdStudentName,
          className: payload['الفئة'] ?? 'بلا فئة',
          year: payload['السنه الدراسية'],
        },
      });
      setNotice('تم إنشاء حساب الطالب بنجاح');
      setShowCreateStudentForm(false);
      setNewStudentForm({
        'الرقم الجامعي': '',
        'كلمة السر': '',
        'اسم الطالب': '',
        'اسم الاب': '',
        'الكنية': '',
        'القسم': defaultStudentSection,
        'الفئة': '',
        'السنه الدراسية': '',
        'رقم الهاتف': '',
        'البريد الإلكتروني': '',
        'نوع التسجيل': 'جديد',
        'ملاحظة': '',
      });
      await refreshStudentDirectory();
    } catch (error) {
      console.error('Supabase Error Detail:', error);

      if (isDuplicateStudentIdError(error)) {
        setNotice('الرقم الجامعي موجود مسبقاً، يرجى استخدام رقم جامعي آخر أو تعديل بيانات الطالب الحالي.');
        return;
      }

      setNotice(`تعذر إنشاء حساب الطالب: ${getSupabaseErrorText(error)}`);
    }
  };

  const normalizedAdminSearch = adminSearch.trim().toLowerCase();
  const getAdminStudentName = (record: AdminRecord) => {
    const studentId = String(getAdminRecordValue(record, ['الرقم الجامعي', 'student_id', 'studentId'])).trim();
    return adminStudentNames[studentId] || getFullStudentName(record);
  };
  const getAdminStudentYear = (record: AdminRecord) => {
    const studentId = String(getAdminRecordValue(record, ['الرقم الجامعي', 'student_id', 'studentId'])).trim();
    return adminStudentYears[studentId] || String(getAdminRecordValue(record, ['السنه الدراسية', 'year']) || '').trim();
  };
  const getAdminStudentClass = (record: AdminRecord) => {
    const studentId = String(getAdminRecordValue(record, ['الرقم الجامعي', 'student_id', 'studentId'])).trim();
    return adminStudentClasses[studentId] || String(getAdminRecordValue(record, ['الفئة', 'class', 'class_name']) || '').trim();
  };
  const filteredAdminAttendance = useMemo(() => adminAttendance.filter((record) => {
    const searchable = [
      getAdminRecordValue(record, ['الرقم الجامعي', 'student_id', 'studentId']),
      getAdminStudentName(record),
      getAdminRecordCourse(record),
    ].join(' ').toLowerCase();
    const course = getAdminRecordCourse(record);
    const date = getAdminRecordDate(record).slice(0, 10);
    return (!normalizedAdminSearch || searchable.includes(normalizedAdminSearch))
      && (!adminCourseFilter || course === adminCourseFilter)
      && (!adminDateFrom || date >= adminDateFrom)
      && (!adminDateTo || date <= adminDateTo)
      && (!adminYearFilter || getAdminStudentYear(record) === adminYearFilter)
      && (!adminClassFilter || getAdminStudentClass(record) === adminClassFilter);
  }), [adminAttendance, normalizedAdminSearch, adminCourseFilter, adminDateFrom, adminDateTo, adminYearFilter, adminClassFilter, adminStudentNames, adminStudentYears, adminStudentClasses]);

  const filteredAdminWarnings = useMemo(() => adminWarnings.filter((record) => {
    const searchable = [
      getAdminRecordValue(record, ['الرقم الجامعي', 'student_id', 'studentId']),
      getAdminStudentName(record),
      getAdminRecordCourse(record),
      getAdminRecordValue(record, ['السبب', 'التفاصيل']),
    ].join(' ').toLowerCase();
    const course = getAdminRecordCourse(record);
    const date = getAdminRecordDate(record).slice(0, 10);
    return (!normalizedAdminSearch || searchable.includes(normalizedAdminSearch))
      && (!adminCourseFilter || course === adminCourseFilter)
      && (!adminDateFrom || date >= adminDateFrom)
      && (!adminDateTo || date <= adminDateTo)
      && (!adminYearFilter || getAdminStudentYear(record) === adminYearFilter)
      && (!adminClassFilter || getAdminStudentClass(record) === adminClassFilter);
  }), [adminWarnings, normalizedAdminSearch, adminCourseFilter, adminDateFrom, adminDateTo, adminYearFilter, adminClassFilter, adminStudentNames, adminStudentYears, adminStudentClasses]);

  const adminStudentIds = useMemo(() => Array.from(new Set([
    ...filteredAdminAttendance,
    ...filteredAdminWarnings,
  ].map((record) => String(getAdminRecordValue(record, ['الرقم الجامعي', 'student_id', 'studentId']))).filter(Boolean))), [filteredAdminAttendance, filteredAdminWarnings]);

  const adminCombinedRecords = useMemo(() => [
    ...filteredAdminAttendance.map((record) => {
      const rawStatus = String(getAdminRecordValue(record, ['الحالة', 'status']) ?? '').toLocaleLowerCase();
      return {
        record,
        kind: 'attendance' as const,
        status: ['غائب', 'غياب', 'غياب مبرر', 'غياب غير مبرر', 'absent'].includes(rawStatus)
          ? 'غائب' as const
          : 'حاضر' as const,
      };
    }),
    ...filteredAdminWarnings.map((record) => ({ record, kind: 'warning' as const, status: 'غائب' as const })),
  ].filter((item) => adminRecordType === 'all'
    || (adminRecordType === 'present' && item.status === 'حاضر')
    || (adminRecordType === 'absent' && item.status === 'غائب')), [
    filteredAdminAttendance,
    filteredAdminWarnings,
    adminRecordType,
  ]);

  const adminStudentSummary = useMemo(() => adminStudentIds.map((studentId) => {
    const source = [...filteredAdminAttendance, ...filteredAdminWarnings]
      .find((record) => String(getAdminRecordValue(record, ['الرقم الجامعي', 'student_id', 'studentId'])) === studentId);
    const attendanceRows = filteredAdminAttendance.filter((record) =>
      String(getAdminRecordValue(record, ['الرقم الجامعي', 'student_id', 'studentId'])) === studentId);
    const warningRows = filteredAdminWarnings.filter((record) =>
      String(getAdminRecordValue(record, ['الرقم الجامعي', 'student_id', 'studentId'])) === studentId);
    const present = attendanceRows.filter((record) =>
      ['حاضر', 'present'].includes(String(getAdminRecordValue(record, ['الحالة', 'status']) || '').toLocaleLowerCase())).length;
    const absent = attendanceRows.filter((record) =>
      ['غائب', 'absent'].includes(String(getAdminRecordValue(record, ['الحالة', 'status']) || '').toLocaleLowerCase())).length
      + warningRows.length;
    return {
      studentId,
      name: getAdminStudentName(source ?? {}),
      year: source ? getAdminStudentYear(source) : '',
      className: source ? getAdminStudentClass(source) : '',
      present,
      absent,
    };
  }).sort((first, second) =>
    first.name.localeCompare(second.name, 'ar', { sensitivity: 'base' })
    || first.studentId.localeCompare(second.studentId, 'ar')
  ), [adminStudentIds, filteredAdminAttendance, filteredAdminWarnings, adminStudentNames, adminStudentYears, adminStudentClasses]);

  const getAdminAbsenceCount = (record: AdminRecord) => {
    const studentId = String(getAdminRecordValue(record, ['الرقم الجامعي', 'student_id', 'studentId'])).trim();
    return adminStudentSummary.find((student) => student.studentId === studentId)?.absent ?? 0;
  };

  const studentClassOptions = useMemo(() => {
    const options = new Set<string>(['بدون فئة', 'أ', 'ب', 'ج', 'د']);
    academicClasses.forEach((academicClass) => {
      if (academicClass.name) options.add(academicClass.name);
    });
    studentDirectory.forEach((student) => {
      const className = String(student['الفئة'] ?? '').trim();
      if (className) options.add(className);
      if (!className || className === 'غير محدد') options.add('بدون فئة');
    });
    return Array.from(options);
  }, [academicClasses, studentDirectory]);

  const filteredStudentDirectory = useMemo(() => {
    const normalizedSearch = studentDirectorySearch.trim().toLowerCase();
    return studentDirectory.filter((student) => {
      const studentId = String(student['الرقم الجامعي'] ?? student.id ?? '').trim();
      const studentName = String(student['اسم الطالب'] ?? '').trim();
      const fatherName = String(student['اسم الاب'] ?? '').trim();
      const familyName = String(student['الكنية'] ?? '').trim();
      const section = String(student['القسم'] ?? '').trim();
      const rawClassName = String(student['الفئة'] ?? '').trim();
      const className = rawClassName || 'بدون فئة';
      const normalizedClassName = className === 'غير محدد' ? 'بدون فئة' : className;
      const year = String(student['السنه الدراسية'] ?? '').trim();
      const searchable = `${studentId} ${studentName} ${fatherName} ${familyName} ${section} ${normalizedClassName}`.toLowerCase();

      const matchesSearch = !normalizedSearch || searchable.includes(normalizedSearch);
      const matchesClass = !studentClassFilter || (studentClassFilter === 'بدون فئة' ? (!rawClassName || rawClassName === 'غير محدد') : normalizedClassName === studentClassFilter);
      const matchesYear = !studentYearFilter || year === studentYearFilter;
      const matchesSection = !studentSectionFilter || section === studentSectionFilter;

      return matchesSearch && matchesClass && matchesYear && matchesSection;
    });
  }, [studentDirectory, studentDirectorySearch, studentClassFilter, studentYearFilter, studentSectionFilter]);

  const studentFileGradesBySubject = useMemo(() => {
    const groups = new Map<string, SupervisorStudentGrade[]>();
    (studentFileGrades ?? []).forEach((grade) => {
      const subjectGrades = groups.get(grade.subject) ?? [];
      subjectGrades.push(grade);
      groups.set(grade.subject, subjectGrades);
    });
    return Array.from(groups, ([subject, grades]) => ({ subject, grades }));
  }, [studentFileGrades]);

  const filteredAuditLogs = useMemo(() => {
    const searchTerm = auditLogSearch.trim().toLocaleLowerCase();
    return auditLogs.filter((log) => {
      const userType = String(getAdminRecordValue(log, ['user_type']) ?? '');
      const action = String(getAdminRecordValue(log, ['action']) ?? '');
      const details = getAdminRecordValue(log, ['details']);
      const detailsRecord = details && typeof details === 'object' && !Array.isArray(details)
        ? details as Record<string, unknown>
        : {};
      const detailSearchableText = typeof details === 'string' ? details : JSON.stringify(details ?? {});
      const searchableText = [
        getAdminRecordValue(log, ['full_name']),
        getAdminRecordValue(log, ['username']),
        getAdminRecordValue(log, ['user_id']),
        getAdminRecordValue(log, ['ip_address']),
        getAdminRecordValue(log, ['path']),
        action,
        detailSearchableText,
      ].join(' ').toLocaleLowerCase();
      const matchesUser = auditLogUserType === 'all' || userType === auditLogUserType;
      const matchesAction = auditLogActionType === 'all'
        || (auditLogActionType === 'authentication' && /_(login|logout)$/.test(action))
        || (auditLogActionType === 'password' && (/password/.test(action) || detailsRecord.passwordChanged === true))
        || (auditLogActionType === 'class' && (/class|الفئة/.test(action) || /class|الفئة/.test(detailSearchableText)))
        || (auditLogActionType === 'attendance' && /attendance|warning/.test(action))
        || (auditLogActionType === 'management' && /academic_|teacher_account|supervisor_(created|updated|deleted)/.test(action))
        || (auditLogActionType === 'accounts' && /student_(created|updated)|account/.test(action))
        || (auditLogActionType === 'grades' && /teacher_grade|student_grades_viewed/.test(action))
        || (auditLogActionType === 'other' && !/_(login|logout)$|password|class|attendance|warning|created|updated|deleted|account|academic_|teacher_grade|student_grades_viewed/.test(action));
      return matchesUser && matchesAction && (!searchTerm || searchableText.includes(searchTerm));
    });
  }, [auditLogs, auditLogSearch, auditLogUserType, auditLogActionType]);

  const handleWarningToAttendance = async (warning: AdminRecord) => {
    setAdminLoading(true);
    const attendanceResult = await insertAdminAttendance({ ...warning, 'اسم الطالب': getAdminStudentName(warning) }, supervisorUsername);
    if (!attendanceResult.success) {
      setNotice(`تعذر تسجيل الحضور: ${attendanceResult.error}`);
      setAdminLoading(false);
      return;
    }

    const deleteResult = await deleteAdminWarning(warning);
    if (!deleteResult.success) {
      setNotice(`تم تسجيل الحضور، لكن تعذر حذف الإنذار: ${deleteResult.error}`);
    } else {
      setNotice('تم تحويل الإنذار إلى سجل حضور بنجاح.');
      writeAuditLog({
        action: 'warning_to_attendance',
        userType: 'supervisor',
        username: supervisorUsername,
        details: { studentId: getAdminRecordValue(warning, ['الرقم الجامعي']), warningId: getAdminRecordId(warning) },
      });
    }
    await refreshAdminData();
  };

  const handleDeleteWarning = async (warning: AdminRecord) => {
    if (!window.confirm('هل تريد حذف هذا الإنذار نهائيًا؟')) return;
    setAdminLoading(true);
    const result = await deleteAdminWarning(warning);
    writeAuditLog({
      action: 'warning_deleted',
      userType: 'supervisor',
      username: supervisorUsername,
      details: { studentId: getAdminRecordValue(warning, ['الرقم الجامعي']), warningId: getAdminRecordId(warning) },
    });
    setNotice(result.success ? 'تم حذف الإنذار بنجاح.' : `تعذر حذف الإنذار: ${result.error}`);
    await refreshAdminData();
  };

  const handleAttendanceStatus = async (record: AdminRecord, status: 'حاضر' | 'غائب', details = '') => {
    setAdminLoading(true);
    const result = await updateAdminAttendance(record, status, details || (status === 'غائب' ? 'غياب مبرر' : ''));
    writeAuditLog({
      action: 'attendance_updated',
      userType: 'supervisor',
      username: supervisorUsername,
      details: { studentId: getAdminRecordValue(record, ['الرقم الجامعي']), status, absenceReason: details || (status === 'غائب' ? 'غياب مبرر' : '') },
    });
    setNotice(result.success ? 'تم تحديث حالة الحضور.' : `تعذر تحديث سجل الحضور: ${result.error}`);
    await refreshAdminData();
  };

  const handleDeleteAttendance = async (record: AdminRecord) => {
    if (!window.confirm('هل تريد حذف سجل الحضور هذا نهائيًا؟')) return;
    setAdminLoading(true);
    const result = await deleteAdminAttendance(record);
    writeAuditLog({
      action: 'attendance_deleted',
      userType: 'supervisor',
      username: supervisorUsername,
      details: { studentId: getAdminRecordValue(record, ['الرقم الجامعي']), attendanceId: getAdminRecordId(record) },
    });
    setNotice(result.success ? 'تم حذف سجل الحضور بنجاح.' : `تعذر حذف سجل الحضور: ${result.error}`);
    await refreshAdminData();
  };

  const handleSupervisorFormSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!supervisorForm.username.trim() || (!editingSupervisorId && !supervisorForm.password.trim())) {
      setNotice('أدخل اسم المستخدم وكلمة المرور للمشرف الجديد.');
      return;
    }
    setAdminLoading(true);
    const current = supervisorRecords.find((row) => getSupervisorRecordId(row) === editingSupervisorId);
    const result = current
      ? await updateSupervisorRecord(current, supervisorForm)
      : await createSupervisorRecord(supervisorForm.username.trim(), supervisorForm.password.trim(), supervisorForm.degree);
    writeAuditLog({
      action: current ? 'supervisor_updated' : 'supervisor_created',
      userType: 'supervisor',
      username: supervisorUsername,
      details: { targetUsername: supervisorForm.username.trim(), targetDegree: supervisorForm.degree },
    });

    if (result.success && supervisorLoggedIn && supervisorUsername.trim() === supervisorForm.username.trim()) {
      const updatedDegree = normalizeSupervisorDegree(supervisorForm.degree) || supervisorForm.degree || '3';
      syncCurrentSupervisorSession(updatedDegree, supervisorForm.username.trim());
      setSelectedFeature((previous) => previous && getSupervisorFeatures(updatedDegree).includes(previous) ? previous : null);
      setNotice('تم تحديث درجة المشرف وحُدّثت صلاحيات الحساب فوراً.');
    } else {
      setNotice(result.success ? 'تم حفظ بيانات المشرف.' : `تعذر حفظ المشرف: ${result.error}`);
    }

    setSupervisorForm({ username: '', password: '', degree: '3' });
    setEditingSupervisorId('');
    await refreshAdminData();
  };

  const handleSupervisorDelete = async (row: AdminRecord) => {
    if (!window.confirm('هل تريد حذف حساب المشرف نهائيًا؟')) return;
    setAdminLoading(true);
    const result = await deleteSupervisorRecord(row);
    writeAuditLog({ action: 'supervisor_deleted', userType: 'supervisor', username: supervisorUsername, details: { targetUsername: getSupervisorCredentials(row).username, targetDegree: getSupervisorDegree(row) } });
    setNotice(result.success ? 'تم حذف المشرف.' : `تعذر حذف المشرف: ${result.error}`);
    await refreshAdminData();
  };

  const handleSupervisorProfileSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const { currentPassword, newPassword, confirmPassword } = supervisorProfileForm;
    if (!currentPassword || !newPassword || !confirmPassword) {
      setNotice('أدخل كلمة المرور الحالية والجديدة وتأكيد كلمة المرور الجديدة.');
      return;
    }
    if (newPassword.length < 6) {
      setNotice('يجب أن تتكون كلمة المرور الجديدة من 6 محارف على الأقل.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setNotice('كلمة المرور الجديدة وتأكيدها غير متطابقين.');
      return;
    }

    setSupervisorProfileLoading(true);
    try {
      const { data, error } = await supabase.from('المشرفين').select('*');
      if (error) throw error;
      const rows = Array.isArray(data) ? data as AdminRecord[] : [];
      const current = rows.find((row) => normalizeSupervisorValue(
        row['اسم المستخدم'] ?? row.username ?? row['اسم_المستخدم'] ?? row.user_name
      ) === normalizeSupervisorValue(supervisorUsername));
      if (!current) {
        setNotice('تعذر العثور على حساب المشرف الحالي.');
        return;
      }

      const credentials = getSupervisorCredentials(current);
      if (normalizeSupervisorValue(credentials.password) !== normalizeSupervisorValue(currentPassword)) {
        setNotice('كلمة المرور الحالية غير صحيحة.');
        return;
      }

      const id = getSupervisorRecordId(current);
      const idKey = supervisorIdCandidates.find((candidate) => String(current[candidate] ?? '') === id) ?? 'id';
      const passwordKey = getSupervisorFieldKey(current, 'password');
      const { error: updateError } = await supabase
        .from('المشرفين')
        .update({ [passwordKey]: newPassword })
        .eq(idKey, id);
      if (updateError) throw updateError;

      setSupervisorPassword('');
      setSupervisorProfileForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
      setNotice('تم تغيير كلمة مرور المشرف بنجاح.');
      writeAuditLog({ action: 'supervisor_password_changed', userType: 'supervisor', username: supervisorUsername });
    } catch (error) {
      console.error('Supervisor profile update failed:', error);
      setNotice(`تعذر تحديث بيانات المشرف: ${getSupabaseErrorText(error)}`);
    } finally {
      setSupervisorProfileLoading(false);
    }
  };

  useEffect(() => {
    void refreshRecentSessions();
  }, []);

  useEffect(() => {
    const rememberedUsername = window.localStorage.getItem(rememberedSupervisorUsernameKey) ?? '';
    const rememberedPassword = window.localStorage.getItem(rememberedSupervisorPasswordKey) ?? '';
    if (rememberedUsername || rememberedPassword) {
      setSupervisorUsername(rememberedUsername);
      setSupervisorPassword(rememberedPassword);
    }
  }, []);

  useEffect(() => {
    if (supervisorLoggedIn && supervisorUsername) {
      void refreshSupervisorSessionFromDatabase(supervisorUsername);
    }
  }, [supervisorLoggedIn, supervisorUsername, supervisorDegree]);

  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && supervisorLoggedIn && supervisorUsername) {
        void refreshSupervisorSessionFromDatabase(supervisorUsername);
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [supervisorLoggedIn, supervisorUsername, supervisorDegree]);

  useEffect(() => {
    if (supervisorLoggedIn && selectedFeature === 'students') {
      const timer = window.setTimeout(() => {
        void refreshStudentDirectory();
      }, studentDirectorySearch ? 300 : 0);
      return () => window.clearTimeout(timer);
    }
  }, [
    supervisorLoggedIn,
    selectedFeature,
    studentDirectorySearch,
    refreshStudentDirectory,
  ]);

  useEffect(() => {
    if (supervisorLoggedIn && selectedFeature === 'teacher_accounts') {
      void refreshTeacherAccounts();
    }
  }, [supervisorLoggedIn, selectedFeature, refreshTeacherAccounts]);

  useEffect(() => {
    if (supervisorLoggedIn && (
      selectedFeature === 'teacher_management'
      || selectedFeature === 'class_schedule'
      || selectedFeature === 'attendance'
      || selectedFeature === 'students'
      || selectedFeature === 'create_student'
    )) {
      void refreshAcademicManagement();
    }
  }, [supervisorLoggedIn, selectedFeature, refreshAcademicManagement]);

  const handleSupervisorLogin = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    const username = supervisorUsername.trim();
    const password = supervisorPassword.trim();

    if (!username || !password) {
      setNotice('يرجى إدخال اسم المستخدم وكلمة المرور');
      return;
    }

    setLoading(true);
    try {
      const supervisor = await findSupervisorLogin(username, password);
      if (!supervisor || !('match' in supervisor) || supervisor.match !== true) {
        const supportResponse = await fetch('/api/student-chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          cache: 'no-store',
          body: JSON.stringify({ action: 'support-login', studentId: username, password }),
        });
        const supportResult = await supportResponse.json() as {
          success?: boolean;
          studentName?: string;
        };
        if (supportResponse.ok && supportResult.success) {
          const features = getSupervisorFeatures('4');
          setSupervisorUsername(username);
          setSupervisorPassword(password);
          setSupervisorAccountType('support_student');
          setSupervisorDegree('4');
          setSupervisorFeatures(features);
          setSelectedFeature(null);
          setSupervisorLoggedIn(true);
          if (rememberSupervisorCredentials) {
            window.localStorage.setItem(rememberedSupervisorUsernameKey, username);
            window.localStorage.setItem(rememberedSupervisorPasswordKey, password);
          } else {
            window.localStorage.removeItem(rememberedSupervisorUsernameKey);
            window.localStorage.removeItem(rememberedSupervisorPasswordKey);
          }
          window.localStorage.setItem(supervisorSessionStorageKey, JSON.stringify({
            username,
            degree: '4',
            features,
            selectedFeature: null,
            accountType: 'support_student',
          } satisfies StoredSupervisorSession));
          setNotice(`مرحبًا ${supportResult.studentName ?? ''}. تم تسجيل الدخول إلى لوحة التحكم بصلاحيات الدرجة الرابعة.`);
          return;
        }

        const failedReason = supervisor && 'reason' in supervisor ? supervisor.reason : 'username';
        writeAuditLog({
          action: 'supervisor_login_failed',
          userType: 'supervisor',
          username,
          details: { reason: failedReason, portal: 'supervisor_dashboard' },
        });

        if (failedReason === 'username' || failedReason === 'password') {
          setNotice('اسم المستخدم أو كلمة المرور غير صحيحة');
        } else if (failedReason === 'degree') {
          setNotice('لا توجد صلاحيات مفعلة لهذا الحساب');
        } else {
          setNotice('اسم المستخدم أو كلمة المرور غير صحيحة أو الدرجة غير مسموحة');
        }

        setLoading(false);
        return;
      }

      const row = supervisor.row as Record<string, unknown>;
      const features = getSupervisorFeatures(getSupervisorDegree(row));
      if (!features.length) {
        setNotice('تم التحقق من الحساب، لكن لا توجد وظائف متاحة لهذه الدرجة');
        return;
      }
      setSupervisorLoggedIn(true);
      setSupervisorFeatures(features);
      setSupervisorAccountType('supervisor');
      setSupervisorDegree(getSupervisorDegree(row));
      if (rememberSupervisorCredentials) {
        window.localStorage.setItem(rememberedSupervisorUsernameKey, username);
        window.localStorage.setItem(rememberedSupervisorPasswordKey, password);
      } else {
        window.localStorage.removeItem(rememberedSupervisorUsernameKey);
        window.localStorage.removeItem(rememberedSupervisorPasswordKey);
      }
      window.localStorage.setItem(supervisorSessionStorageKey, JSON.stringify({
        username,
        degree: getSupervisorDegree(row),
        features,
        selectedFeature: null,
        accountType: 'supervisor',
      } satisfies StoredSupervisorSession));
      writeAuditLog({
        action: 'supervisor_login',
        userType: 'supervisor',
        username,
        details: {
          degree: getSupervisorDegree(row),
          features,
          loginMethod: 'username_password',
          portal: 'supervisor_dashboard',
        },
      });
      setSelectedFeature(null);
      setNotice('تم تسجيل الدخول بأمان. اختر الوظيفة المطلوبة للمتابعة.');
    } catch (error) {
      const message = getSupabaseErrorText(error);
      console.error('Supervisor auth error:', message);
      writeAuditLog({
        action: 'supervisor_login_failed',
        userType: 'supervisor',
        username,
        details: { reason: 'authentication_service_error', portal: 'supervisor_dashboard' },
      });
      setNotice(`حدث خطأ في تسجيل دخول المشرف: ${message}`);
    } finally {
      setLoading(false);
    }
  };

  const stats = useMemo(() => {
    const total = Object.keys(attendanceData).length;
    const present = Object.values(attendanceData).filter((item) => item.status === 'present').length;
    const absent = Object.values(attendanceData).filter((item) => item.status === 'absent').length;
    const pending = total - present - absent;

    return { total, present, absent, pending };
  }, [attendanceData]);
  const canRecordHistoricalAttendance = supervisorDegree === '1' || supervisorAccountType === 'support_student';

  const resumeAttendanceSession = useCallback(async (sessionId: string) => {
    const response = await fetch('/api/supervisor/attendance-session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'resume',
        sessionId,
        username: supervisorUsername,
        password: supervisorPassword,
      }),
    });
    const result = await response.json() as {
      success?: boolean;
      error?: string;
      session?: Record<string, unknown>;
      draft?: Record<string, AttendanceEntry>;
    };
    if (!response.ok || !result.success || !result.session) {
      throw new Error(result.error || 'تعذر استئناف جلسة الحضور.');
    }

    const session = normalizeSessionRow(result.session);
    if (!session) throw new Error('بيانات الجلسة غير مكتملة.');
    const rows = await fetchStudentsByClass(session.classValue, session.studentYear);
    writeCachedStudents(session.classValue, session.studentYear, rows);
    let draft = result.draft ?? {};
    try {
      const snapshot = JSON.parse(window.localStorage.getItem(activeAttendanceSnapshotKey) || 'null') as {
        session?: RecentAttendanceSession;
        attendanceData?: Record<string, AttendanceEntry>;
      } | null;
      if (snapshot?.session?.id === session.id && snapshot.attendanceData) {
        draft = { ...draft, ...snapshot.attendanceData };
      }
    } catch (error) {
      console.error('Local attendance draft fallback failed:', error);
    }
    const attendanceByStudent = rows.reduce<Record<string, AttendanceEntry>>((map, student) => {
      const studentId = getStudentIdentifier(student);
      if (!studentId) return map;
      const savedEntry = draft[studentId];
      map[studentId] = savedEntry && ['pending', 'present', 'absent'].includes(savedEntry.status)
        ? { ...savedEntry, id: studentId, name: getFullStudentName(student), year: normalizeText(student['السنه الدراسية']), saved: false }
        : {
          id: studentId,
          name: getFullStudentName(student),
          status: 'pending',
          timestamp: null,
          year: normalizeText(student['السنه الدراسية']),
        };
      return map;
    }, {});

    setSelectedCourse(session.course);
    setSelectedClass(session.classValue);
    setSelectedYear(session.studentYear);
    setSelectedAttendanceDate(session.sessionDate);
    setHistoricalAttendanceMode(session.isPaperImport || session.sessionDate < getLocalDate());
    setStudents(rows);
    setAttendanceData(attendanceByStudent);
    setActiveSession({ ...session, status: 'نشطة', endedAt: '' });
    setSessionActive(true);
    setAttendanceStudentSearch('');
    setSelectedFeature('attendance');
    window.history.replaceState(null, '', `/attendance/${encodeURIComponent(session.id)}`);
    void loadRecentAttendanceSessions().then(setRecentSessions).catch((error: unknown) => {
      console.error('Recent attendance sessions load failed:', getSupabaseErrorText(error));
    });
    setNotice('تم استئناف الجلسة وحالة حضور الطلاب من آخر نقطة محفوظة.');
  }, [supervisorUsername, supervisorPassword]);

  useEffect(() => {
    const sessionId = new URLSearchParams(window.location.search).get('sessionId')?.trim() ?? '';
    if (!sessionId || !supervisorLoggedIn || !supervisorFeatures.includes('attendance')
      || handledSessionLinkRef.current === sessionId) return;

    handledSessionLinkRef.current = sessionId;
    setLoading(true);
    void resumeAttendanceSession(sessionId)
      .catch((error: unknown) => {
        console.error('Attendance session link restore failed:', error);
        setNotice(error instanceof Error ? error.message : 'تعذر استئناف الجلسة.');
      })
      .finally(() => setLoading(false));
  }, [supervisorLoggedIn, supervisorFeatures, resumeAttendanceSession]);

  useEffect(() => {
    if (!activeSession || activeSession.status !== 'نشطة' || !supervisorLoggedIn || !students.length) return;
    const saveDraft = () => {
      attendanceDraftSyncRef.current = attendanceDraftSyncRef.current
        .catch(() => undefined)
        .then(async () => {
          const response = await fetch('/api/supervisor/attendance-session', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'save_draft',
              sessionId: activeSession.id,
              username: supervisorUsername,
              password: supervisorPassword,
              draft: attendanceData,
            }),
          });
          if (!response.ok) {
            const result = await response.json() as { error?: string };
            throw new Error(result.error || `HTTP ${response.status}`);
          }
        })
        .catch((error: unknown) => console.error('Attendance draft sync failed:', error));
    };
    const timer = window.setTimeout(() => { void saveDraft(); }, 250);
    window.addEventListener('online', saveDraft);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('online', saveDraft);
    };
  }, [activeSession, attendanceData, supervisorLoggedIn, supervisorUsername, supervisorPassword, students.length]);

  const startSession = async () => {
    if (loading || sessionActive) return;
    if (supervisorDegree === '4' && !isAttendanceBusinessHours()
      && !(supervisorAccountType === 'support_student' && historicalAttendanceMode)) {
      setNotice('تسجيل الحضور لمشرفي الدرجة الرابعة متاح من الأحد إلى الخميس، من 08:00 حتى 14:00 بتوقيت دمشق فقط.');
      return;
    }
    if (!academicManagementLoaded) {
      setNotice(academicManagementLoading
        ? 'انتظر حتى تكتمل قائمة المواد والفئات.'
        : 'تعذر تحميل قائمة المواد المسجلة. حدّث القائمة ثم أعد المحاولة.');
      return;
    }
    if (!selectedCourse || !selectedClass) {
      setNotice('يرجى اختيار المادة والفئة أولاً');
      return;
    }
    if (!academicSubjects.some((subject) => subject.student_year === selectedYear && subject.name === selectedCourse)) {
      setNotice('المادة المختارة غير موجودة ضمن المواد المسجلة لهذه السنة.');
      return;
    }
    if (historicalAttendanceMode && !canRecordHistoricalAttendance) {
      setNotice('ترحيل الحضور السابق متاح لمشرف الدرجة الأولى وقسم الدعم فقط.');
      return;
    }

    const attendanceDate = historicalAttendanceMode
      ? selectedAttendanceDate
      : new Date().toISOString().slice(0, 10);
    const parsedAttendanceDate = new Date(`${attendanceDate}T00:00:00.000Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(attendanceDate)
      || Number.isNaN(parsedAttendanceDate.getTime())
      || parsedAttendanceDate.toISOString().slice(0, 10) !== attendanceDate
      || attendanceDate > getLocalDate()) {
      setNotice('اختر تاريخاً صحيحاً لا يتجاوز تاريخ اليوم.');
      return;
    }

    setLoading(true);
    try {
      const { data: todayRows, error: todayError } = await supabase.from(tableCandidates.sessions[0])
        .select('*')
        .eq('session_date', attendanceDate);
      if (todayError) throw todayError;
      const sameDaySessions = (todayRows ?? [])
        .map((row) => normalizeSessionRow(row as Record<string, unknown>))
        .filter((session): session is RecentAttendanceSession => Boolean(session))
        .filter((session) => session.course === selectedCourse
          && normalizeClassValue(session.classValue) === normalizeClassValue(selectedClass));
      const existingSession = sameDaySessions.find((session) => session.status === 'نشطة');

      if (existingSession) {
        if (normalizeSupervisorValue(existingSession.supervisor) !== normalizeSupervisorValue(supervisorUsername)) {
          setNotice(`هذه الجلسة محجوزة للمشرف ${existingSession.supervisor} حتى يستأنفها أو تُحذف من مشرف الدرجة الأولى.`);
          return;
        }
        await resumeAttendanceSession(existingSession.id);
        return;
      }

      let rows: StudentRow[];
      try {
        rows = await fetchStudentsByClass(selectedClass, selectedYear);
        writeCachedStudents(selectedClass, selectedYear, rows);
      } catch (error) {
        rows = readCachedStudents(selectedClass, selectedYear);
        if (!rows.length) throw error;
        setNotice('تعذر الاتصال مؤقتاً، تم تحميل آخر قائمة طلاب محفوظة محلياً.');
      }
      if (!rows.length) {
        setNotice('لا يوجد طلاب مسجلون في هذه الفئة والسنة المحددة');
        return;
      }

      const created = await createAttendanceSession(
        selectedCourse,
        selectedClass,
        supervisorUsername,
        selectedYear,
        attendanceDate,
        historicalAttendanceMode,
      );
      if (created.error || !created.session) {
        const message = getSupabaseErrorText(created.error);
        const lowerMessage = message.toLowerCase();
        setNotice(lowerMessage.includes('does not exist') || lowerMessage.includes('relation')
          ? 'يجب إنشاء جدول جلسات الحضور في Supabase أولاً لمنع فتح جلسات متزامنة.'
          : lowerMessage.includes('duplicate') || lowerMessage.includes('unique') || lowerMessage.includes('23505')
            ? 'تعذر إنشاء معرف فريد للجلسة. أعد المحاولة.'
          : `تعذر فتح جلسة الحضور: ${message}`);
        return;
      }

      const map = rows.reduce<Record<string, AttendanceEntry>>((acc, row) => {
        const studentId = getStudentIdentifier(row);
        if (!studentId) return acc;
        acc[studentId] = {
          id: studentId,
          name: normalizeText(row['اسم الطالب']),
          status: 'pending',
          timestamp: null,
          year: normalizeText(row['السنه الدراسية']),
        };
        return acc;
      }, {});

      setStudents(rows);
      setAttendanceData(map);
      setSessionActive(true);
      setActiveSession(created.session);
      setSelectedAttendanceDate(attendanceDate);
      window.history.replaceState(null, '', `/attendance/${encodeURIComponent(created.session.id)}`);
      void refreshRecentSessions();
      writeAuditLog({
        action: 'attendance_session_started',
        userType: 'supervisor',
        username: supervisorUsername,
        details: {
          course: selectedCourse,
          classValue: selectedClass,
          year: selectedYear,
          attendanceDate,
          historicalImport: historicalAttendanceMode,
          studentCount: rows.length,
        },
      });
      setNotice(`تم بدء جلسة الحضور للفئة ${selectedClass} في مادة ${selectedCourse}`);
    } catch (error) {
      const message = getSupabaseErrorText(error);
      console.error('Attendance fetch failed:', message);
      setNotice(`حدث خطأ أثناء جلب الطلاب من قاعدة البيانات: ${message}`);
    } finally {
      setLoading(false);
    }
  };

  const updateStudentStatus = async (student: StudentRow, status: AttendanceStatus, absenceReason?: AbsenceReason) => {
    if (supervisorDegree === '4' && !isAttendanceBusinessHours()
      && !(supervisorAccountType === 'support_student' && activeSession?.isPaperImport)) {
      setNotice('انتهت ساعات تسجيل الحضور لمشرفي الدرجة الرابعة. لم يتم تسجيل أي تغيير.');
      return;
    }
    const studentId = getStudentIdentifier(student);
    if (!studentId) return;

    const normalizedReason = status === 'absent' ? normalizeAbsenceReason(absenceReason) : '';

    const timestamp = new Date().toLocaleTimeString('ar-EG', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });

    setAttendanceData((prev) => ({
      ...prev,
      [studentId]: {
        id: studentId,
        name: getFullStudentName(student),
        status,
        timestamp,
        year: normalizeText(student['السنه الدراسية']),
        absenceReason: normalizedReason,
        saved: false,
      },
    }));

    setNotice(`تم تسجيل حالة الطالب ${getFullStudentName(student)} ${status === 'absent' ? `على أنه غائب (${normalizedReason})` : 'بنجاح'}. اضغط حفظ الجلسة للمزامنة.`);
    writeAuditLog({
      action: 'attendance_status_selected',
      userType: 'supervisor',
      username: supervisorUsername,
      details: { studentId, studentName: getFullStudentName(student), status, absenceReason: normalizedReason || undefined, course: selectedCourse, classValue: selectedClass },
    });
  };

  const createAttendanceChallenge = useCallback(async (
    sessionId = activeSession?.id,
    frequencyHz = attendanceToneFrequency,
  ) => {
    if (!sessionId) {
      setAudioChallengeStatus('لا توجد جلسة حضور نشطة لنشر رمزها. ابدأ الجلسة أولاً.');
      return '';
    }
    const tokenBytes = new Uint8Array(16);
    window.crypto.getRandomValues(tokenBytes);
    const token = Array.from(tokenBytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    const challengePayload = `UDTI|ATTEND|${selectedCourse}|${selectedClass}|${token}|${Date.now()}`;
    const tokenDigest = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
    const storedToken = Array.from(new Uint8Array(tokenDigest), (byte) => byte.toString(16).padStart(2, '0')).join('');
    if (!supervisorUsername) {
      setAudioChallengeStatus('تعذر التحقق من المشرف. سجّل الخروج ثم ادخل مجددًا.');
      return '';
    }

    setAttendanceChallengeQr('');
    setShowAttendanceChallengeQr(false);
    try {
      const response = await fetch('/api/attendance/challenge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId,
          supervisorUsername,
          tokenDigest: storedToken,
          frequencyHz,
        }),
      });
      const result = await response.json() as { success?: boolean; error?: string };
      if (!response.ok || !result.success) {
        console.error('Attendance challenge publish failed:', result.error || response.status);
        setAudioChallengeStatus(result.error === 'attendance-challenge-server-key-missing'
          ? 'إعداد الخادم ناقص: أضف SUPABASE_SERVICE_ROLE_KEY إلى متغيرات بيئة الخادم.'
          : result.error === 'attendance-sessions-table-missing'
            ? 'جدول جلسات الحضور غير موجود في قاعدة البيانات المتصلة. شغّل ملف supabase-attendance-sessions.sql في مشروع Supabase الصحيح.'
          : result.error === 'attendance-challenge-supervisor-invalid'
            ? 'انتهت صلاحية تسجيل دخول المشرف. سجّل الدخول مجددًا.'
            : 'فشل نشر رمز الحضور إلى قاعدة البيانات. راجع اتصال الخادم بـ Supabase وحاول مرة أخرى.');
        return '';
      }
    } catch (error) {
      console.error('Attendance challenge publish request failed:', error);
      setAudioChallengeStatus('تعذر الاتصال بخادم التطبيق لنشر الرمز. تحقق من اتصال الخادم ثم أعد المحاولة.');
      return '';
    }

    setAttendanceChallengeQr(challengePayload);
    setShowAttendanceChallengeQr(true);
    setAudioChallengeStatus('تم نشر رمز الجلسة بنجاح. يمكن للطلاب استخدام الصوت أو QR البديل.');
    return challengePayload;
  }, [activeSession, attendanceToneFrequency, selectedClass, selectedCourse, supervisorUsername]);

  const triggerAttendanceUltrasonicTone = useCallback(async (frequencyHz = attendanceToneFrequency) => {
    if (typeof window === 'undefined') return;
    if (attendanceToneCleanupRef.current) return;

    const AudioConstructor = window.AudioContext || (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioConstructor) {
      setAudioChallengeStatus('المتصفح الحالي لا يدعم تشغيل إشارات الموجات فوق الصوتية. استخدم رمز QR البديل.');
      return;
    }

    const audioContext = new AudioConstructor();
    try {
      await audioContext.resume();
    } catch (error) {
      console.error('Attendance audio context could not start:', error);
      await audioContext.close();
      setAudioChallengeStatus('تعذر تشغيل الصوت على هذا الجهاز. استخدم QR البديل.');
      return;
    }
    const challengePayload = await createAttendanceChallenge(activeSession?.id, frequencyHz);
    if (!challengePayload) {
      await audioContext.close();
      setAudioChallengeStatus('تعذر تجهيز جلسة الحضور. أعد المحاولة أو استخدم التسجيل اليدوي.');
      return;
    }
    const oscillator = audioContext.createOscillator();
    const gainNode = audioContext.createGain();

    oscillator.type = 'sine';
    oscillator.frequency.value = frequencyHz;
    gainNode.gain.value = 0;
    oscillator.connect(gainNode);
    gainNode.connect(audioContext.destination);

    try {
      oscillator.start();
    } catch (error) {
      console.error('Attendance tone playback failed:', error);
      await audioContext.close();
      setAudioChallengeStatus('تعذر تشغيل الإشارة الصوتية على هذا الجهاز. استخدم QR البديل.');
      return;
    }

    let pulseOn = false;
    const pulseTimer = window.setInterval(() => {
      pulseOn = !pulseOn;
      const now = audioContext.currentTime;
      gainNode.gain.cancelScheduledValues(now);
      gainNode.gain.setTargetAtTime(pulseOn ? 0.025 : 0, now, 0.025);
    }, 900);
    const renewalTimer = window.setInterval(() => {
      void createAttendanceChallenge(activeSession?.id, frequencyHz);
    }, 60_000);
    const cleanup = () => {
      window.clearInterval(pulseTimer);
      window.clearInterval(renewalTimer);
      try { oscillator.stop(); } catch { /* oscillator may already be stopped */ }
      void audioContext.close();
      attendanceToneCleanupRef.current = null;
      setAudioChallengeBusy(false);
    };
    attendanceToneCleanupRef.current = cleanup;
    setAudioChallengeBusy(true);
    setAudioChallengeStatus(`يتم تكرار النبض على تردد ${frequencyHz} هرتز حتى إيقافه. غيّر النطاق إذا لم تستجب الأجهزة.`);
  }, [activeSession?.id, attendanceToneFrequency, createAttendanceChallenge]);

  const handleScannedStudentQr = (rawValue: string) => {
    const qrParts = rawValue.trim().split('|');
    const studentId = qrParts[0]?.toUpperCase() === 'UDTI' ? String(qrParts[2] ?? '').trim() : rawValue.trim();
    if (!studentId) {
      setNotice('رمز QR لا يحتوي على رقم جامعي صالح.');
      return;
    }

    const student = students.find((candidate) => getStudentIdentifier(candidate) === studentId);
    if (!student) {
      setNotice(`لم يتم العثور على الطالب صاحب الرقم ${studentId} ضمن طلاب هذه الجلسة.`);
      return;
    }

    if (scannedQrStudentIdsRef.current.has(studentId)) return;
    scannedQrStudentIdsRef.current.add(studentId);

    if (attendanceData[studentId]?.status === 'present') {
      setNotice(`الطالب ${getFullStudentName(student)} مسجل حاضر مسبقًا.`);
      return;
    }

    void updateStudentStatus(student, 'present');
    setScannedStudentName(getFullStudentName(student));
    setQrScanSuccess(true);
    if (qrScanSuccessTimerRef.current !== null) window.clearTimeout(qrScanSuccessTimerRef.current);
    qrScanSuccessTimerRef.current = window.setTimeout(() => {
      setQrScanSuccess(false);
      setScannedStudentName('');
      qrScanSuccessTimerRef.current = null;
    }, 2000);
  };
  qrScanHandlerRef.current = handleScannedStudentQr;

  useEffect(() => {
    if (!showQrScanner || !sessionActive) return;

    let cancelled = false;
    const videoElement = qrVideoRef.current;
    if (!videoElement) return;

    const reader = new BrowserMultiFormatReader();
    setQrScannerLoading(true);
    setQrScannerError('');

    void reader.decodeFromConstraints({ video: { facingMode: { ideal: 'environment' } } }, videoElement, (result) => {
      if (!result || cancelled) return;
      qrScanHandlerRef.current(result.getText());
    }).then((controls) => {
      if (cancelled) {
        controls.stop();
        return;
      }
      qrScannerControlsRef.current = controls;
      setQrScannerLoading(false);
    }).catch(() => {
      if (cancelled) return;
      setQrScannerLoading(false);
      setQrScannerError('تعذر تشغيل الكاميرا. اسمح للمتصفح باستخدام الكاميرا ثم أعد المحاولة.');
    });

    return () => {
      cancelled = true;
      qrScannerControlsRef.current?.stop();
      qrScannerControlsRef.current = null;
    };
  }, [showQrScanner, sessionActive]);

  useEffect(() => {
    if (!showQrScanner) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [showQrScanner]);

  useEffect(() => () => {
    if (qrScanSuccessTimerRef.current !== null) window.clearTimeout(qrScanSuccessTimerRef.current);
    attendanceToneCleanupRef.current?.();
  }, []);

  const handleSendTelegramForStudent = async (student: StudentRow, messageText = 'تذكير بالحضور') => {
    const studentName = getFullStudentName(student);
    const studentYear = normalizeText(student['السنه الدراسية']);
    const studentClass = normalizeText(student['الفئة']) !== 'غير متوفر' ? normalizeText(student['الفئة']) : 'بدون فئة';
    const studentId = getStudentIdentifier(student) || 'غير محدد';
    const notificationEnabled = student.telegram_notifications_enabled ?? student['telegram_notifications_enabled'] ?? false;
    const isNotificationEnabled = typeof notificationEnabled === 'string'
      ? notificationEnabled.toLowerCase() === 'true' || notificationEnabled === '1' || notificationEnabled.toLowerCase() === 'yes'
      : Boolean(notificationEnabled);
    const chatId = String(student.telegram_chat_id ?? student['telegram_chat_id'] ?? '').trim();

    if (!isNotificationEnabled || !chatId) {
      setNotice(`تم إيقاف تنبيهات التليجرام لهذا الطالب (${studentName}) أو لا يوجد له Chat ID.`);
      return;
    }

    const message = buildStudentTelegramMessage({
      studentName,
      studentId,
      studentYear,
      studentClass,
      statusText: messageText,
      title: 'نظام الإدارة',
    });

    try {
      const result = await sendTelegramNotification(message, { chatId, enabled: isNotificationEnabled });
      if (result && result.ok !== false) {
        setNotice(`تم إرسال تنبيه الطالب ${studentName} إلى التليجرام بنجاح.`);
      } else if (result?.status === 'chat_not_found' || String(result?.description ?? '').toLowerCase().includes('chat not found')) {
        setNotice('يرجى التأكد من فتح بوت المعهد على التلجرام والضغط على Start أولاً');
      } else {
        setNotice(`فشل إرسال تنبيه الطالب ${studentName} إلى التليجرام.`);
      }
    } catch (error) {
      console.error('Telegram student notify failed:', error);
      setNotice(`تعذر إرسال تنبيه الطالب ${studentName} إلى التليجرام.`);
    }
  };

  const handleSendTelegramToAll = async () => {
    const recipients = students.filter((student) => {
      const enabled = student.telegram_notifications_enabled ?? student['telegram_notifications_enabled'] ?? false;
      const notificationEnabled = typeof enabled === 'string'
        ? ['true', '1', 'yes'].includes(enabled.trim().toLowerCase())
        : Boolean(enabled);
      const chatId = String(student.telegram_chat_id ?? student['telegram_chat_id'] ?? '').trim();
      return notificationEnabled && Boolean(chatId);
    });

    if (!recipients.length) {
      setNotice('لا يوجد طلاب في الجلسة فعّلوا تنبيهات تلجرام وربطوا حساباتهم.');
      return;
    }

    setIsSendingTelegramToAll(true);
    let sent = 0;
    let failed = 0;
    const statusText = `تنبيه حضور: جلسة مادة ${selectedCourse} للفئة ${selectedClass} قائمة الآن. يرجى التوجه إلى القاعة.`;

    try {
      for (const student of recipients) {
        const chatId = String(student.telegram_chat_id ?? student['telegram_chat_id'] ?? '').trim();
        const message = buildStudentTelegramMessage({
          studentName: getFullStudentName(student),
          studentId: getStudentIdentifier(student) || 'غير محدد',
          studentYear: String(student['السنه الدراسية'] ?? 'غير محددة'),
          studentClass: String(student['الفئة'] ?? 'غير محددة'),
          statusText,
          title: 'تنبيه الحضور',
        });
        try {
          const result = await sendTelegramNotification(message, { chatId, enabled: true });
          if (result && result.ok !== false) sent += 1;
          else failed += 1;
        } catch {
          failed += 1;
        }
      }
      setNotice(`اكتمل إرسال تنبيه تلجرام: تم إرساله إلى ${sent} طالب${failed ? `، وتعذر إرساله إلى ${failed}` : ''}.`);
    } finally {
      setIsSendingTelegramToAll(false);
    }
  };

  const handleSendStudentEmail = async (student: StudentRow, messageText = 'تذكير بالحضور') => {
    const studentName = getFullStudentName(student);
    const email = String(student['البريد الإلكتروني'] ?? '').trim();
    if (!email) {
      setNotice(`لا يوجد بريد إلكتروني مسجل للطالب ${studentName}.`);
      return;
    }

    try {
      const response = await fetch('/api/supervisor/student-message', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email,
          studentName,
          studentId: getStudentIdentifier(student),
          studentYear: String(student['السنه الدراسية'] ?? 'غير محددة'),
          studentClass: String(student['الفئة'] ?? 'غير محددة'),
          message: messageText,
        }),
      });
      const result = await response.json() as { success?: boolean; error?: string };
      setNotice(result.success ? `تم إرسال البريد الإلكتروني للطالب ${studentName} بنجاح.` : `تعذر إرسال البريد الإلكتروني للطالب ${studentName}.`);
    } catch (error) {
      console.error('Student email notify failed:', error);
      setNotice(`تعذر إرسال البريد الإلكتروني للطالب ${studentName}.`);
    }
  };

  const openStudentMessageComposer = (student: StudentRow, channel: 'telegram' | 'email') => {
    setMessageComposer({ student, channel });
    setMessageComposerText('');
  };

  const sendComposedStudentMessage = async () => {
    if (!messageComposer || !messageComposerText.trim()) {
      setNotice('اكتب محتوى الرسالة أولاً.');
      return;
    }

    setMessageComposerSending(true);
    try {
      if (messageComposer.channel === 'telegram') {
        await handleSendTelegramForStudent(messageComposer.student, messageComposerText.trim());
      } else {
        await handleSendStudentEmail(messageComposer.student, messageComposerText.trim());
      }
      setMessageComposer(null);
      setMessageComposerText('');
    } finally {
      setMessageComposerSending(false);
    }
  };

  const resetSession = async () => {
    let draftSyncFailed = false;
    if (activeSession) {
      try {
        await attendanceDraftSyncRef.current.catch(() => undefined);
        const response = await fetch('/api/supervisor/attendance-session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'save_draft',
            sessionId: activeSession.id,
            username: supervisorUsername,
            password: supervisorPassword,
            draft: attendanceData,
          }),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
      } catch (error) {
        draftSyncFailed = true;
        console.error('Attendance draft save before leaving failed:', error);
      }
    }
    attendanceToneCleanupRef.current?.();
    setSessionActive(false);
    setAttendanceChallengeQr('');
    setShowAttendanceChallengeQr(false);
    setAudioChallengeStatus('');
    window.history.replaceState(null, '', '/attendance');
    setNotice(draftSyncFailed
      ? 'تم إيقاف العرض مؤقتاً والجلسة باقية. تعذر رفع آخر تغييرات للخادم؛ ستبقى محفوظة على هذا الجهاز وتتم إعادة المزامنة عند عودة الاتصال.'
      : 'تم إيقاف العرض مؤقتاً. بقيت الجلسة محجوزة ويمكن استئنافها من رابط الجلسة دون فقدان البيانات.');
  };

  const saveSession = async () => {
    if (saveInProgressRef.current || loading || pendingAttendanceFlushInProgress) return;
    if (supervisorDegree === '4' && !isAttendanceBusinessHours()
      && !(supervisorAccountType === 'support_student' && activeSession?.isPaperImport)) {
      setNotice('حفظ الحضور لمشرفي الدرجة الرابعة متاح فقط خلال ساعات الدوام الرسمية.');
      return;
    }
    const pendingStudents = students.filter((student) => {
      const studentId = getStudentIdentifier(student);
      return attendanceData[studentId]?.status !== 'present' && attendanceData[studentId]?.status !== 'absent';
    });

    if (pendingStudents.length > 0) {
      setNotice(`لا يمكن إنهاء الجلسة بعد. يجب تسجيل كل الطلاب أولاً: بقي ${pendingStudents.length} طالب بانتظار التسجيل.`);
      return;
    }

    saveInProgressRef.current = true;
    pendingAttendanceFlushInProgress = true;
    const attendanceKeys = Object.keys(attendanceData);

    console.log('[attendance][saveSession] begin save', {
      studentsCount: students.length,
      attendanceKeys,
      selectedCourse,
      selectedClass,
      selectedYear,
      attendanceData,
    });

    if (!students.length || !attendanceKeys.length) {
      console.warn('[attendance][saveSession] attendance state is empty before save', {
        studentsCount: students.length,
        attendanceKeys,
        attendanceData,
      });
      setNotice('لا توجد بيانات للحضور لحفظها؛ حالة الحضور فارغة أو لا تحتوي على أرقام الطلاب');
      saveInProgressRef.current = false;
      pendingAttendanceFlushInProgress = false;
      return;
    }

    setLoading(true);
    try {
      const jobs: PendingAttendanceJob[] = [];

      for (const student of students) {
        const studentId = getStudentIdentifier(student);
        const entry = attendanceData[studentId];

        console.log('[attendance][saveSession] processing student', { studentId, student, entry, status: entry?.status });

        if (!entry) {
          console.warn('[attendance][saveSession] no attendance entry for student', { studentId, student });
          continue;
        }

        const status = entry.status;
        if (!status || !['pending', 'present', 'absent'].includes(status)) {
          console.warn('[attendance][saveSession] invalid attendance status for student', { studentId, status, entry });
          continue;
        }

        if (entry.saved) continue;

        if (entry.status === 'pending') {
          jobs.push({
            type: 'delete',
            student,
            course: selectedCourse,
            classValue: selectedClass,
            status: 'pending',
            supervisor: supervisorUsername,
            queuedAt: new Date().toISOString(),
            attendanceDate: activeSession?.sessionDate,
            sessionId: activeSession?.id,
          });
          continue;
        }

        jobs.push({
          type: 'attendance',
          student,
          course: selectedCourse,
          classValue: selectedClass,
          status,
          absenceReason: entry.absenceReason || 'غياب مبرر',
          supervisor: supervisorUsername,
          queuedAt: new Date().toISOString(),
          attendanceDate: activeSession?.sessionDate,
          sessionId: activeSession?.id,
        });

        if (status === 'absent') {
          jobs.push({
            type: 'warning',
            student,
            course: selectedCourse,
            classValue: selectedClass,
            status: 'absent',
            absenceReason: entry.absenceReason || 'غياب مبرر',
            supervisor: supervisorUsername,
            queuedAt: new Date().toISOString(),
            attendanceDate: activeSession?.sessionDate,
            sessionId: activeSession?.id,
          });
        }

        if (status === 'present') {
          jobs.push({
            type: 'delete_warning',
            student,
            course: selectedCourse,
            classValue: selectedClass,
            status: 'present',
            absenceReason: '',
            supervisor: supervisorUsername,
            queuedAt: new Date().toISOString(),
            attendanceDate: activeSession?.sessionDate,
            sessionId: activeSession?.id,
          });
        }
      }

      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        enqueueAttendanceJobs(jobs);
        setNotice(`لا يوجد اتصال حالياً. تم حفظ ${jobs.length} عملية محلياً وستتم مزامنتها تلقائياً عند عودة الإنترنت.`);
        return;
      }

      const results = await Promise.all(jobs.map(async (job) => ({
        job,
        saved: await savePendingAttendanceJob(job),
      })));
      const failedJobs = results.filter((result) => !result.saved).map((result) => result.job);
      if (failedJobs.length) enqueueAttendanceJobs(failedJobs);

      const savedRecords = results.filter((result) => result.saved && result.job.type === 'attendance').length;
      const savedWarnings = results.filter((result) => result.saved && result.job.type === 'warning').length;
      console.log('[attendance][saveSession] final save summary', { savedRecords, savedWarnings, failedJobs: failedJobs.length, attendanceKeys });
      setNotice(failedJobs.length
        ? `تم حفظ ${savedRecords} سجل و${savedWarnings} إنذار، وتعذر حفظ ${failedJobs.length} عملية. ستتم إعادة المحاولة تلقائياً؛ إذا استمر الخطأ فتحقق من تحديث قاعدة البيانات بملف supabase-attendance-sessions.sql.`
        : `تم حفظ البيانات بنجاح: ${savedRecords} سجل حضور و ${savedWarnings} إنذار`);
      if (!failedJobs.length) {
        attendanceToneCleanupRef.current?.();
        if (activeSession && !(await closeSavedAttendanceSession(activeSession.id))) {
          setNotice('تم حفظ سجلات الحضور، لكن تعذر إغلاق الجلسة في قاعدة البيانات. أعد الضغط على إنهاء الجلسة للمحاولة مجدداً.');
          return;
        }
        setSessionActive(false);
        setActiveSession(null);
        setStudents([]);
        setAttendanceData({});
        setAttendanceStudentSearch('');
        setAttendanceChallengeQr('');
        setShowAttendanceChallengeQr(false);
        setShowQrScanner(false);
        window.history.replaceState(null, '', '/attendance');
        setNotice('تم إنهاء الجلسة وحفظ الحضور والغياب بنجاح.');
        await refreshRecentSessions();
      }
      writeAuditLog({
        action: 'attendance_session_saved',
        userType: 'supervisor',
        username: supervisorUsername,
        details: {
          course: selectedCourse,
          classValue: selectedClass,
          attendanceDate: activeSession?.sessionDate,
          historicalImport: Boolean(activeSession && (activeSession.isPaperImport || activeSession.sessionDate < getLocalDate())),
          savedRecords,
          savedWarnings,
          failedJobs: failedJobs.length,
        },
      });
    } catch (error) {
      console.error('[attendance][saveSession] fatal save error:', error);
      setNotice('حدث خطأ أثناء حفظ بيانات الحضور');
    } finally {
      saveInProgressRef.current = false;
      pendingAttendanceFlushInProgress = false;
      setLoading(false);
    }
  };

  const currentCourseText = selectedCourse || 'غير محدد';
  const currentClassText = selectedClass || 'غير محدد';
  const isHistoricalSession = Boolean(activeSession
    && (activeSession.isPaperImport || activeSession.sessionDate < getLocalDate()));
  const matchingAttendanceStudents = students
    .filter((student) => {
      const searchTerm = attendanceStudentSearch.trim().toLocaleLowerCase();
      if (!searchTerm) return true;
      const studentText = `${getFullStudentName(student)} ${getStudentIdentifier(student)}`.toLocaleLowerCase();
      return studentText.includes(searchTerm);
    })
    .sort((first, second) =>
      getFullStudentName(first).localeCompare(getFullStudentName(second), 'ar', { sensitivity: 'base' })
      || getStudentIdentifier(first).localeCompare(getStudentIdentifier(second), 'ar')
    );
  const exportableAttendanceSessions = recentSessions.filter((session) => session.status === 'محفوظة');
  const exportableAttendanceCourses = [...new Set(exportableAttendanceSessions.map((session) => session.course))]
    .sort((first, second) => first.localeCompare(second, 'ar'));
  const exportableAttendanceDates = [...new Set(exportableAttendanceSessions.map((session) => session.sessionDate))]
    .sort((first, second) => second.localeCompare(first));
  const exportableAttendanceSessionsForDate = attendanceExportDate
    ? exportableAttendanceSessions.filter((session) => session.sessionDate === attendanceExportDate)
    : exportableAttendanceSessions;

  return (
    <main className="attendance-shell" dir="rtl">
      <div className="attendance-page">
        <div className="attendance-topbar">
          {supervisorLoggedIn ? (
            <button
              type="button"
              className="inline-flex items-center gap-2 px-4 py-2 bg-slate-200 hover:bg-slate-300 text-slate-800 rounded-lg font-semibold transition-all cursor-pointer z-50"
              onClick={async () => {
                if (supervisorUsername) {
                  await refreshSupervisorSessionFromDatabase(supervisorUsername);
                }
                attendanceToneCleanupRef.current?.();
                setSelectedFeature(null);
                setSessionActive(false);
                window.history.replaceState(null, '', '/attendance');
                setNotice('تمت العودة إلى صفحة وظائف المشرفين.');
              }}
            >
              ← العودة للوحة التحكم
            </button>
          ) : (
            <div className="attendance-entry-links">
              <Link
                href="/"
                className="inline-flex items-center gap-2 px-4 py-2 bg-slate-200 hover:bg-slate-300 text-slate-800 rounded-lg font-semibold transition-all cursor-pointer z-50"
              >
                ← العودة للصفحة الرئيسية
              </Link>
              <Link href="/teacher" className="attendance-teacher-link">دخول المدرسين</Link>
            </div>
          )}
          {supervisorLoggedIn && (
            <div
              className="supervisor-identity-badge"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 10,
                background: '#f8fafc',
                border: '1px solid #cbd5e1',
                color: '#0f172a',
                borderRadius: 999,
                padding: '8px 14px',
                fontSize: 13,
                fontWeight: 700,
                margin: '0 8px',
              }}
            >
              <span>{supervisorDegree === 'support' ? 'موظف الدعم:' : 'المشرف:'} {supervisorUsername || 'غير محدد'}</span>
              <span>•</span>
              <span>الدرجة: {getSupervisorDegreeLabel(supervisorDegree) || 'مشرف'}</span>
              <span>•</span>
              <span>اسم الدرجة: {getSupervisorDegreeLabel(supervisorDegree) || 'مشرف'}</span>
            </div>
          )}
          {supervisorLoggedIn && (
            <button
              type="button"
              className="back-link"
              onClick={() => {
                attendanceToneCleanupRef.current?.();
                writeAuditLog({
                  action: 'supervisor_logout',
                  userType: 'supervisor',
                  username: supervisorUsername,
                  details: {
                    degree: supervisorDegree,
                    lastFeature: selectedFeature,
                    activeAttendanceSession: Boolean(activeSession),
                  },
                });
                window.localStorage.removeItem(supervisorSessionStorageKey);
                handledSessionLinkRef.current = '';
                window.history.replaceState(null, '', '/attendance');
                setSupervisorLoggedIn(false);
                setSessionActive(false);
                setSupervisorUsername('');
                setSupervisorPassword('');
                setSupervisorFeatures([]);
                setSupervisorAccountType(null);
                setSupervisorDegree('');
                setSelectedFeature(null);
                setNotice('تم تسجيل خروج المشرف');
              }}
              style={{ background: 'transparent', border: 'none', cursor: 'pointer' }}
            >
              تسجيل خروج المشرف
            </button>
          )}
        </div>

        {messageComposer && (
          <div className="student-message-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="student-message-title">
            <section className="student-message-modal">
              <div className="student-message-modal-header">
                <div>
                  <span className="feature-panel-kicker">نظام الإدارة</span>
                  <h2 id="student-message-title">إرسال رسالة إلى {getFullStudentName(messageComposer.student)}</h2>
                </div>
                <button type="button" className="student-message-close" onClick={() => setMessageComposer(null)} aria-label="إغلاق">×</button>
              </div>
              <div className="student-message-meta">
                العنوان تلقائيًا: <strong>نظام الإدارة</strong> · وسيلة الإرسال: <strong>{messageComposer.channel === 'telegram' ? 'تلجرام' : 'البريد الإلكتروني'}</strong>
              </div>
              <textarea
                value={messageComposerText}
                onChange={(event) => setMessageComposerText(event.target.value)}
                placeholder="اكتب محتوى الرسالة هنا..."
                rows={6}
                autoFocus
              />
              <div className="student-message-modal-actions">
                <button type="button" className="action-button warning" onClick={() => setMessageComposer(null)}>إلغاء</button>
                <button type="button" className="action-button primary" onClick={() => void sendComposedStudentMessage()} disabled={messageComposerSending || !messageComposerText.trim()}>
                  {messageComposerSending ? 'جاري الإرسال...' : 'إرسال الرسالة'}
                </button>
              </div>
            </section>
          </div>
        )}

        {!supervisorSessionReady && <div className="loading-box">جارٍ استعادة جلسة المشرف...</div>}

        {supervisorSessionReady && !supervisorLoggedIn && (
          <section className="panel">
            <div className="panel-header">
              <span>تسجيل دخول المشرف</span>
            </div>

            <form onSubmit={handleSupervisorLogin}>
              <div className="field-group">
                <label htmlFor="supervisor-user">اسم المستخدم أو الرقم الجامعي</label>
                <input
                  id="supervisor-user"
                  type="text"
                  autoComplete="username"
                  value={supervisorUsername}
                  onChange={(event) => setSupervisorUsername(event.target.value)}
                  placeholder="أدخل اسم المستخدم أو الرقم الجامعي"
                  required
                />
              </div>

              <div className="field-group">
                <label htmlFor="supervisor-password">كلمة المرور</label>
                <input
                  id="supervisor-password"
                  type="password"
                  autoComplete="current-password"
                  value={supervisorPassword}
                  onChange={(event) => setSupervisorPassword(event.target.value)}
                  placeholder="أدخل كلمة المرور"
                  required
                />
              </div>

              <label style={{ display: 'flex', alignItems: 'center', gap: 6, margin: '0 0 12px', color: '#64748b', fontSize: 12 }}>
                <input
                  type="checkbox"
                  checked={rememberSupervisorCredentials}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    setRememberSupervisorCredentials(checked);
                    if (!checked) {
                      window.localStorage.removeItem(rememberedSupervisorUsernameKey);
                      window.localStorage.removeItem(rememberedSupervisorPasswordKey);
                    }
                  }}
                  style={{ width: 14, height: 14, margin: 0 }}
                />
                تذكر اسم المستخدم وكلمة المرور
              </label>

              <button className="action-button primary" type="submit" disabled={loading}>
                {loading ? 'جاري التحقق...' : 'دخول المشرف / قسم الدعم'}
              </button>
            </form>

          </section>
        )}

        {notice && <div className="notice-box">{notice}</div>}

        {supervisorSessionReady && !supervisorLoggedIn && <div className="loading-box">يجب تسجيل دخول المشرف قبل استخدام نظام الحضور والغياب</div>}

        {supervisorLoggedIn && !selectedFeature && (
          <section className="supervisor-feature-panel">
            <div className="feature-panel-heading">
              <span className="feature-panel-kicker">مساحة المشرف</span>
              <h1>اختر الوظيفة المطلوبة</h1>
              <p>الوظائف الظاهرة هنا تعتمد على صلاحيات حسابك.</p>
            </div>

            <div className="supervisor-feature-grid">
              {supervisorFeatures.includes('announcements') && (
                <button type="button" className="supervisor-feature-card" onClick={() => {
                  setSelectedFeature('announcements');
                  const stored = JSON.parse(window.localStorage.getItem(supervisorSessionStorageKey) || '{}') as StoredSupervisorSession;
                  window.localStorage.setItem(supervisorSessionStorageKey, JSON.stringify({ ...stored, selectedFeature: 'announcements' }));
                  writeAuditLog({ action: 'feature_opened', userType: 'supervisor', username: supervisorUsername, details: { feature: 'announcements' } });
                }}>
                  <span className="feature-icon" aria-hidden="true">📢</span>
                  <span><strong>الإعلانات</strong><small>نشر إعلان للطلاب بحسب السنة والمادة</small></span>
                  <span className="feature-arrow" aria-hidden="true">←</span>
                </button>
              )}
              {supervisorFeatures.includes('course_lectures') && (
                <button type="button" className="supervisor-feature-card" onClick={() => {
                  setSelectedFeature('course_lectures');
                  const stored = JSON.parse(window.localStorage.getItem(supervisorSessionStorageKey) || '{}') as StoredSupervisorSession;
                  window.localStorage.setItem(supervisorSessionStorageKey, JSON.stringify({ ...stored, selectedFeature: 'course_lectures' }));
                  writeAuditLog({ action: 'feature_opened', userType: 'supervisor', username: supervisorUsername, details: { feature: 'course_lectures' } });
                }}>
                  <span className="feature-icon" aria-hidden="true">📚</span>
                  <span><strong>المقررات والمحاضرات</strong><small>رفع محاضرات المواد ومراجعتها وحذفها</small></span>
                  <span className="feature-arrow" aria-hidden="true">←</span>
                </button>
              )}
              {supervisorFeatures.includes('feedback') && (
                <button type="button" className="supervisor-feature-card" onClick={() => {
                  setSelectedFeature('feedback');
                  setStudentFeedbackError('');
                  const stored = JSON.parse(window.localStorage.getItem(supervisorSessionStorageKey) || '{}') as StoredSupervisorSession;
                  window.localStorage.setItem(supervisorSessionStorageKey, JSON.stringify({ ...stored, selectedFeature: 'feedback' }));
                  writeAuditLog({ action: 'feature_opened', userType: 'supervisor', username: supervisorUsername, details: { feature: 'feedback' } });
                  void loadStudentFeedback();
                }}>
                  <span className="feature-icon" aria-hidden="true">✉</span>
                  <span>
                    <strong>شكاوى ومقترحات الطلاب</strong>
                    <small>قراءة رسائل الطلاب والاطلاع على تفاصيلها</small>
                  </span>
                  <span className="feature-arrow" aria-hidden="true">←</span>
                </button>
              )}
              {supervisorFeatures.includes('chat') && (
                <button
                  type="button"
                  className="supervisor-feature-card"
                  onClick={() => {
                    setSelectedFeature('chat');
                    const stored = JSON.parse(window.localStorage.getItem(supervisorSessionStorageKey) || '{}') as StoredSupervisorSession;
                    window.localStorage.setItem(supervisorSessionStorageKey, JSON.stringify({ ...stored, selectedFeature: 'chat' }));
                    writeAuditLog({ action: 'feature_opened', userType: 'supervisor', username: supervisorUsername, details: { feature: 'chat' } });
                  }}
                >
                  <span className="feature-icon" aria-hidden="true">☷</span>
                  <span>
                    <strong>دردشة الطلاب</strong>
                    <small>{supervisorDegree === 'support' ? 'متابعة دردشة السنتين وكتم الطلاب مع السبب' : 'فتح الدردشة أو إغلاقها وإدارة حظر الطلاب'}</small>
                  </span>
                  <span className="feature-arrow" aria-hidden="true">←</span>
                </button>
              )}
              {supervisorFeatures.includes('chat_support') && (
                <button type="button" className="supervisor-feature-card" onClick={() => {
                  setSelectedFeature('chat_support');
                  const stored = JSON.parse(window.localStorage.getItem(supervisorSessionStorageKey) || '{}') as StoredSupervisorSession;
                  window.localStorage.setItem(supervisorSessionStorageKey, JSON.stringify({ ...stored, selectedFeature: 'chat_support' }));
                  writeAuditLog({ action: 'feature_opened', userType: 'supervisor', username: supervisorUsername, details: { feature: 'chat_support' } });
                }}>
                  <span className="feature-icon" aria-hidden="true">♙</span>
                  <span><strong>صلاحيات قسم دعم الدردشة</strong><small>منح أو سحب الصلاحية لحساب طالب قائم</small></span>
                  <span className="feature-arrow" aria-hidden="true">←</span>
                </button>
              )}
              {supervisorFeatures.includes('attendance') && (
                <button
                  type="button"
                  className="supervisor-feature-card"
                  disabled={supervisorDegree === '4' && supervisorAccountType !== 'support_student' && !attendanceWindowOpen}
                  onClick={() => {
                    if (supervisorDegree === '4' && supervisorAccountType !== 'support_student' && !isAttendanceBusinessHours()) {
                      setNotice('تسجيل الحضور متاح من الأحد إلى الخميس، من 08:00 حتى 14:00 بتوقيت دمشق فقط.');
                      return;
                    }
                    setSelectedFeature('attendance');
                    if (supervisorAccountType === 'support_student') {
                      setHistoricalAttendanceMode(true);
                      setSelectedAttendanceDate(getLocalDate());
                    }
                    const stored = JSON.parse(window.localStorage.getItem(supervisorSessionStorageKey) || '{}') as StoredSupervisorSession;
                    window.localStorage.setItem(supervisorSessionStorageKey, JSON.stringify({ ...stored, selectedFeature: 'attendance' }));
                    writeAuditLog({ action: 'feature_opened', userType: 'supervisor', username: supervisorUsername, details: { feature: 'attendance' } });
                    setNotice(supervisorAccountType === 'support_student'
                      ? 'تم فتح ترحيل الحضور والغياب السابق.'
                      : 'تم فتح وظيفة تسجيل الحضور والغياب.');
                  }}
                >
                  <span className="feature-icon" aria-hidden="true">✓</span>
                  <span>
                    <strong>{supervisorAccountType === 'support_student' ? 'إضافة حضور وغياب سابقين' : 'الحضور والغياب'}</strong>
                    <small>{supervisorAccountType === 'support_student'
                      ? 'ترحيل سجلات الحضور الورقية حسب التاريخ والمادة والفئة'
                      : supervisorDegree === '4' ? 'للدرجة الرابعة: الأحد إلى الخميس، 08:00 - 14:00' : 'إدارة جلسات الحضور وتسجيل حالة الطلاب'}</small>
                  </span>
                  <span className="feature-arrow" aria-hidden="true">←</span>
                </button>
              )}
              {supervisorFeatures.includes('degree4_students') && (
                <button type="button" className="supervisor-feature-card" onClick={() => {
                  setSelectedFeature('degree4_students');
                  const stored = JSON.parse(window.localStorage.getItem(supervisorSessionStorageKey) || '{}') as StoredSupervisorSession;
                  window.localStorage.setItem(supervisorSessionStorageKey, JSON.stringify({ ...stored, selectedFeature: 'degree4_students' }));
                  writeAuditLog({ action: 'feature_opened', userType: 'supervisor', username: supervisorUsername, details: { feature: 'degree4_students' } });
                  setNotice('تم فتح إدارة حسابات الطلاب لمشرف الدرجة الرابعة.');
                }}>
                  <span className="feature-icon" aria-hidden="true">＋</span>
                  <span><strong>حسابات الطلاب والدعم</strong><small>إنشاء وبحث ومتابعة الحسابات والتذاكر</small></span>
                  <span className="feature-arrow" aria-hidden="true">←</span>
                </button>
              )}
              {supervisorFeatures.includes('support_tickets') && (
                <button type="button" className="supervisor-feature-card" onClick={() => {
                  setSelectedFeature('support_tickets');
                  const stored = JSON.parse(window.localStorage.getItem(supervisorSessionStorageKey) || '{}') as StoredSupervisorSession;
                  window.localStorage.setItem(supervisorSessionStorageKey, JSON.stringify({ ...stored, selectedFeature: 'support_tickets' }));
                  writeAuditLog({ action: 'feature_opened', userType: 'supervisor', username: supervisorUsername, details: { feature: 'support_tickets' } });
                }}>
                  <span className="feature-icon" aria-hidden="true">✉</span>
                  <span><strong>تذاكر الدعم</strong><small>مراجعة طلبات مشرفي الدرجة الرابعة</small></span>
                  <span className="feature-arrow" aria-hidden="true">←</span>
                </button>
              )}
              {supervisorFeatures.includes('admin') && (
                <button
                  type="button"
                  className="supervisor-feature-card"
                  onClick={() => {
                    setSelectedFeature('admin');
                    const stored = JSON.parse(window.localStorage.getItem(supervisorSessionStorageKey) || '{}') as StoredSupervisorSession;
                    window.localStorage.setItem(supervisorSessionStorageKey, JSON.stringify({ ...stored, selectedFeature: 'admin' }));
                    writeAuditLog({ action: 'feature_opened', userType: 'supervisor', username: supervisorUsername, details: { feature: 'admin' } });
                    void refreshAdminData();
                    setNotice('تم فتح لوحة الإدارة للدرجة الأولى.');
                  }}
                >
                  <span className="feature-icon" aria-hidden="true">⌘</span>
                  <span>
                    <strong>لوحة إدارة الحضور والإنذارات</strong>
                    <small>بحث وتصفية وتعديل سجلات الطلاب بالكامل</small>
                  </span>
                  <span className="feature-arrow" aria-hidden="true">←</span>
                </button>
              )}

              {supervisorFeatures.includes('exam_staff') && (
                <button type="button" className="supervisor-feature-card" onClick={() => {
                  setSelectedFeature('exam_staff');
                  const stored = JSON.parse(window.localStorage.getItem(supervisorSessionStorageKey) ?? '{}') as Partial<StoredSupervisorSession>;
                  window.localStorage.setItem(supervisorSessionStorageKey, JSON.stringify({ ...stored, selectedFeature: 'exam_staff' }));
                }}>
                  <span className="feature-icon" aria-hidden="true">▦</span>
                  <span className="feature-card-copy"><strong>موظف الامتحانات</strong><small>إدارة الطلاب والمواد والحمل والترقية والاستيراد من Excel</small></span>
                  <span className="feature-arrow" aria-hidden="true">←</span>
                </button>
              )}
              {supervisorFeatures.includes('create_student') && (
                <button type="button" className="supervisor-feature-card" onClick={() => {
                  setSelectedFeature('create_student');
                  const stored = JSON.parse(window.localStorage.getItem(supervisorSessionStorageKey) || '{}') as StoredSupervisorSession;
                  window.localStorage.setItem(supervisorSessionStorageKey, JSON.stringify({ ...stored, selectedFeature: 'create_student' }));
                  writeAuditLog({ action: 'feature_opened', userType: 'supervisor', username: supervisorUsername, details: { feature: 'create_student' } });
                  setNotice('تم فتح إنشاء حساب طالب جديد.');
                }}>
                  <span className="feature-icon" aria-hidden="true">＋</span>
                  <span>
                    <strong>إنشاء حساب</strong>
                    <small>إنشاء حساب طالب جديد لمشرفي الدرجة الأولى</small>
                  </span>
                  <span className="feature-arrow" aria-hidden="true">←</span>
                </button>
              )}
              {supervisorFeatures.includes('students') && (
                <button type="button" className="supervisor-feature-card" onClick={() => {
                  setSelectedFeature('students');
                  const stored = JSON.parse(window.localStorage.getItem(supervisorSessionStorageKey) || '{}') as StoredSupervisorSession;
                  window.localStorage.setItem(supervisorSessionStorageKey, JSON.stringify({ ...stored, selectedFeature: 'students' }));
                  writeAuditLog({ action: 'feature_opened', userType: 'supervisor', username: supervisorUsername, details: { feature: 'students' } });
                  setNotice('تم فتح قائمة الطلاب وتعديل بياناتهم.');
                }}>
                  <span className="feature-icon" aria-hidden="true">👥</span>
                  <span>
                    <strong>الطلاب</strong>
                    <small>البحث، التصفية، وتعديل بيانات جميع الطلاب</small>
                  </span>
                  <span className="feature-arrow" aria-hidden="true">←</span>
                </button>
              )}
              {supervisorFeatures.includes('supervisors') && (
                <button type="button" className="supervisor-feature-card" onClick={() => {
                  setSelectedFeature('supervisors');
                  const stored = JSON.parse(window.localStorage.getItem(supervisorSessionStorageKey) || '{}') as StoredSupervisorSession;
                  window.localStorage.setItem(supervisorSessionStorageKey, JSON.stringify({ ...stored, selectedFeature: 'supervisors' }));
                  void refreshAdminData();
                  writeAuditLog({ action: 'feature_opened', userType: 'supervisor', username: supervisorUsername, details: { feature: 'supervisors' } });
                }}>
                  <span className="feature-icon" aria-hidden="true">+</span>
                  <span><strong>إدارة المشرفين</strong><small>إضافة وتعديل وحذف وترقية وخفض الحسابات</small></span>
                  <span className="feature-arrow" aria-hidden="true">←</span>
                </button>
              )}
              {supervisorFeatures.includes('teacher_accounts') && (
                <button type="button" className="supervisor-feature-card" onClick={() => {
                  setSelectedFeature('teacher_accounts');
                  const stored = JSON.parse(window.localStorage.getItem(supervisorSessionStorageKey) || '{}') as StoredSupervisorSession;
                  window.localStorage.setItem(supervisorSessionStorageKey, JSON.stringify({ ...stored, selectedFeature: 'teacher_accounts' }));
                  writeAuditLog({ action: 'feature_opened', userType: 'supervisor', username: supervisorUsername, details: { feature: 'teacher_accounts' } });
                }}>
                  <span className="feature-icon" aria-hidden="true">✎</span>
                  <span><strong>حسابات المدرسين</strong><small>إعداد اسم المستخدم وكلمة المرور لكل مدرس</small></span>
                  <span className="feature-arrow" aria-hidden="true">←</span>
                </button>
              )}
              {supervisorFeatures.includes('teacher_management') && (
                <button type="button" className="supervisor-feature-card" onClick={() => {
                  setSelectedFeature('teacher_management');
                  const stored = JSON.parse(window.localStorage.getItem(supervisorSessionStorageKey) || '{}') as StoredSupervisorSession;
                  window.localStorage.setItem(supervisorSessionStorageKey, JSON.stringify({ ...stored, selectedFeature: 'teacher_management' }));
                  writeAuditLog({ action: 'feature_opened', userType: 'supervisor', username: supervisorUsername, details: { feature: 'teacher_management' } });
                }}>
                  <span className="feature-icon" aria-hidden="true">✎</span>
                  <span><strong>إدارة المدرسين والمواد</strong><small>إضافة وتعديل وحذف المدرسين وتعيين موادهم وسنواتها</small></span>
                  <span className="feature-arrow" aria-hidden="true">←</span>
                </button>
              )}
              {supervisorFeatures.includes('class_schedule') && (
                <button type="button" className="supervisor-feature-card" onClick={() => {
                  setSelectedFeature('class_schedule');
                  const stored = JSON.parse(window.localStorage.getItem(supervisorSessionStorageKey) || '{}') as StoredSupervisorSession;
                  window.localStorage.setItem(supervisorSessionStorageKey, JSON.stringify({ ...stored, selectedFeature: 'class_schedule' }));
                  writeAuditLog({ action: 'feature_opened', userType: 'supervisor', username: supervisorUsername, details: { feature: 'class_schedule' } });
                }}>
                  <span className="feature-icon" aria-hidden="true">▦</span>
                  <span><strong>إدارة الفئات والبرنامج</strong><small>إنشاء الفئات حسب السنة الدراسية وإدارة مواعيد البرنامج</small></span>
                  <span className="feature-arrow" aria-hidden="true">←</span>
                </button>
              )}
              {supervisorFeatures.includes('exam_distributions') && (
                <button type="button" className="supervisor-feature-card" onClick={() => {
                  setSelectedFeature('exam_distributions');
                  const stored = JSON.parse(window.localStorage.getItem(supervisorSessionStorageKey) || '{}') as StoredSupervisorSession;
                  window.localStorage.setItem(supervisorSessionStorageKey, JSON.stringify({ ...stored, selectedFeature: 'exam_distributions' }));
                  writeAuditLog({ action: 'feature_opened', userType: 'supervisor', username: supervisorUsername, details: { feature: 'exam_distributions' } });
                }}>
                  <span className="feature-icon" aria-hidden="true">▦</span>
                  <span><strong>توزيع الطلاب</strong><small>توزيع عشوائي على المخابر حسب السعة ونشر النتيجة للطلاب</small></span>
                  <span className="feature-arrow" aria-hidden="true">←</span>
                </button>
              )}
              {supervisorFeatures.includes('logs') && (
                <button type="button" className="supervisor-feature-card" onClick={() => {
                  setSelectedFeature('logs');
                  const stored = JSON.parse(window.localStorage.getItem(supervisorSessionStorageKey) || '{}') as StoredSupervisorSession;
                  window.localStorage.setItem(supervisorSessionStorageKey, JSON.stringify({ ...stored, selectedFeature: 'logs' }));
                  void refreshAuditLogs();
                  writeAuditLog({ action: 'feature_opened', userType: 'supervisor', username: supervisorUsername, details: { feature: 'logs' } });
                }}>
                  <span className="feature-icon" aria-hidden="true">≡</span>
                  <span><strong>سجلات النظام</strong><small>متابعة حركات الطلاب والمشرفين والعمليات</small></span>
                  <span className="feature-arrow" aria-hidden="true">←</span>
                </button>
              )}
              <button type="button" className="supervisor-feature-card" onClick={() => {
                setSelectedFeature('profile');
                setSupervisorProfileForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
                const stored = JSON.parse(window.localStorage.getItem(supervisorSessionStorageKey) || '{}') as StoredSupervisorSession;
                window.localStorage.setItem(supervisorSessionStorageKey, JSON.stringify({ ...stored, selectedFeature: 'profile' }));
                writeAuditLog({ action: 'feature_opened', userType: 'supervisor', username: supervisorUsername, details: { feature: 'profile' } });
              }}>
                <span className="feature-icon" aria-hidden="true">⚙</span>
                <span><strong>بيانات حسابي</strong><small>تغيير كلمة مرور المشرف وتحديث بيانات الدخول</small></span>
                <span className="feature-arrow" aria-hidden="true">←</span>
              </button>
            </div>
          </section>
        )}

        {supervisorLoggedIn && supervisorFeatures.includes('announcements') && selectedFeature === 'announcements' && (
          <AnnouncementPanel
            mode="supervisor"
            supervisorUsername={supervisorUsername}
            supervisorPassword={supervisorPassword}
            onBack={() => {
              setSelectedFeature(null);
              const stored = JSON.parse(window.localStorage.getItem(supervisorSessionStorageKey) || '{}') as StoredSupervisorSession;
              window.localStorage.setItem(supervisorSessionStorageKey, JSON.stringify({ ...stored, selectedFeature: null }));
            }}
          />
        )}

        {supervisorLoggedIn && supervisorFeatures.includes('course_lectures') && selectedFeature === 'course_lectures' && (
          <CourseMaterialsPanel
            mode="supervisor"
            supervisorUsername={supervisorUsername}
            supervisorPassword={supervisorPassword}
            onBack={() => {
              setSelectedFeature(null);
              const stored = JSON.parse(window.localStorage.getItem(supervisorSessionStorageKey) || '{}') as StoredSupervisorSession;
              window.localStorage.setItem(supervisorSessionStorageKey, JSON.stringify({ ...stored, selectedFeature: null }));
            }}
          />
        )}

        {supervisorLoggedIn && supervisorDegree === '1' && supervisorFeatures.includes('exam_distributions') && selectedFeature === 'exam_distributions' && (
          <ExamDistributionManagement
            supervisorUsername={supervisorUsername}
            supervisorPassword={supervisorPassword}
          />
        )}

        {supervisorLoggedIn && supervisorFeatures.includes('feedback') && selectedFeature === 'feedback' && (
          <section className="admin-dashboard-panel">
            <div className="admin-dashboard-heading">
              <div>
                <span className="feature-panel-kicker">وظائف المشرف</span>
                <h1>شكاوى ومقترحات الطلاب</h1>
                <p>عرض الرسائل المرسلة من الطلاب وتفاصيلها وبيانات أصحابها.</p>
              </div>
              <button type="button" className="action-button primary" onClick={() => void loadStudentFeedback()} disabled={studentFeedbackLoading}>
                {studentFeedbackLoading ? 'جارٍ التحديث...' : 'تحديث الرسائل'}
              </button>
            </div>
            {studentFeedbackError && <p className="teacher-account-notice error" role="alert">{studentFeedbackError}</p>}
            {studentFeedbackLoading ? (
              <div className="loading-box">جارٍ تحميل الرسائل...</div>
            ) : studentFeedback.length ? (
              <div className="admin-record-list">
                {studentFeedback.map((submission) => (
                  <article className="admin-record-item" key={submission.id}>
                    <strong>{submission.kind === 'complaint' ? 'شكوى' : 'اقتراح'} — {submission.category}</strong>
                    <span style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{submission.details}</span>
                    <span>المرسل: {submission.student_name} · الرقم الجامعي: {submission.student_id}</span>
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <time dateTime={submission.created_at}>{new Date(submission.created_at).toLocaleString('ar-SY')}</time>
                      <button
                        type="button"
                        className="action-button danger"
                        onClick={() => void deleteStudentFeedback(submission.id)}
                        disabled={Boolean(deletingStudentFeedbackId)}
                      >
                        {deletingStudentFeedbackId === submission.id ? 'جارٍ الحذف...' : 'حذف الرسالة'}
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            ) : !studentFeedbackError ? (
              <div className="loading-box">لا توجد شكاوى أو اقتراحات مسجلة.</div>
            ) : null}
          </section>
        )}

        {supervisorLoggedIn && supervisorFeatures.includes('chat') && selectedFeature === 'chat' && (
          <SupervisorChatManagement
            supervisorUsername={supervisorUsername}
            supervisorPassword={supervisorPassword}
            supportStudentId={supervisorDegree === 'support' ? supervisorUsername : undefined}
          />
        )}
        {supervisorLoggedIn && supervisorDegree === '1' && selectedFeature === 'chat_support' && (
          <SupportStaffManagement
            supervisorUsername={supervisorUsername}
            supervisorPassword={supervisorPassword}
          />
        )}

        {supervisorLoggedIn && selectedFeature === 'teacher_accounts' && (
          <section className="admin-dashboard-panel teacher-account-management">
            <div className="admin-dashboard-heading">
              <div>
                <span className="feature-panel-kicker">إدارة حسابات الدخول</span>
                <h1>حسابات المدرسين</h1>
                <p>أنشئ حساب المدرس ببياناته الكاملة، أو اختر مدرسًا موجودًا لتعديل اسمه وبيانات دخوله.</p>
              </div>
              <button type="button" className="action-button primary" onClick={() => void refreshTeacherAccounts()} disabled={teacherAccountLoading}>
                {teacherAccountLoading ? 'جارٍ التحديث...' : 'تحديث القائمة'}
              </button>
            </div>
            {teacherAccountNotice && <p className={`teacher-account-notice ${teacherAccountNoticeType}`} role={teacherAccountNoticeType === 'error' ? 'alert' : 'status'}>{teacherAccountNotice}</p>}
            {teacherAccountLoading ? (
              <div className="loading-box">جارٍ تحميل المدرسين...</div>
            ) : (
              <>
                <div className="teacher-account-toolbar">
                  <label>
                    <span>اختر مدرسًا لتعديل بياناته</span>
                    <select
                      value={selectedTeacherAccountId}
                      onChange={(event) => {
                        setSelectedTeacherAccountId(event.target.value);
                        setCreatingTeacherAccount(false);
                      }}
                      disabled={!teacherAccountRows.length}
                    >
                      <option value="">اختر مدرسًا</option>
                      {teacherAccountRows.map((row) => (
                        <option key={String(row.id)} value={String(row.id)}>
                          {String(row.teacher_name ?? 'مدرس')} {row.login_username ? `(@${String(row.login_username)})` : '(لم يكتمل حساب الدخول)'}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button type="button" className="action-button primary" onClick={() => {
                    setCreatingTeacherAccount(true);
                    setSelectedTeacherAccountId('');
                    setNewTeacherAccountDraft({ name: '', username: '', password: '', isActive: true });
                    setTeacherAccountNotice('');
                  }}>
                    + إضافة مدرس جديد
                  </button>
                </div>
                {creatingTeacherAccount ? (
                  <form className="teacher-account-card teacher-management-form" onSubmit={createTeacherAccount}>
                    <h2>إنشاء حساب مدرس جديد</h2>
                    <label><span>الاسم الكامل</span><input value={newTeacherAccountDraft.name} onChange={(event) => setNewTeacherAccountDraft((current) => ({ ...current, name: event.target.value }))} maxLength={160} autoComplete="name" required /></label>
                    <label><span>اسم المستخدم</span><input value={newTeacherAccountDraft.username} onChange={(event) => setNewTeacherAccountDraft((current) => ({ ...current, username: event.target.value }))} minLength={3} maxLength={80} autoComplete="username" required /></label>
                    <label><span>كلمة المرور <small>8 محارف على الأقل</small></span><input type="password" value={newTeacherAccountDraft.password} onChange={(event) => setNewTeacherAccountDraft((current) => ({ ...current, password: event.target.value }))} minLength={8} autoComplete="new-password" required /></label>
                    <label className="checkbox-label"><input type="checkbox" checked={newTeacherAccountDraft.isActive} onChange={(event) => setNewTeacherAccountDraft((current) => ({ ...current, isActive: event.target.checked }))} /> حساب المدرس فعال</label>
                    <div className="student-directory-actions">
                      <button type="submit" className="action-button primary" disabled={savingTeacherAccountId === 'new'}>{savingTeacherAccountId === 'new' ? 'جارٍ الإنشاء...' : 'إنشاء حساب المدرس'}</button>
                      <button type="button" className="action-button" onClick={() => setCreatingTeacherAccount(false)}>إلغاء</button>
                    </div>
                  </form>
                ) : selectedTeacherAccountId ? (() => {
                  const selectedTeacher = teacherAccountRows.find((row) => String(row.id) === selectedTeacherAccountId);
                  const draft = teacherAccountDrafts[selectedTeacherAccountId];
                  if (!selectedTeacher || !draft) return <div className="loading-box">اختر مدرسًا من القائمة لتعديل بياناته.</div>;
                  const subjects = Array.isArray(selectedTeacher.subjects) ? selectedTeacher.subjects.map(String).join('، ') : '';
                  return (
                    <form className="teacher-account-card teacher-management-form" onSubmit={(event) => {
                      event.preventDefault();
                      void saveTeacherAccount(selectedTeacherAccountId);
                    }}>
                      <h2>تعديل بيانات المدرس</h2>
                      <p className="teacher-account-current-subjects">{subjects ? `المواد المسندة: ${subjects}` : 'لا توجد مواد مسندة لهذا المدرس بعد.'}</p>
                      <label><span>الاسم الكامل</span><input value={draft.name} onChange={(event) => setTeacherAccountDrafts((current) => ({ ...current, [selectedTeacherAccountId]: { ...draft, name: event.target.value } }))} maxLength={160} autoComplete="name" required /></label>
                      <label><span>اسم المستخدم</span><input value={draft.username} onChange={(event) => setTeacherAccountDrafts((current) => ({ ...current, [selectedTeacherAccountId]: { ...draft, username: event.target.value } }))} minLength={3} maxLength={80} autoComplete="username" required /></label>
                      <label><span>كلمة مرور جديدة <small>اتركها فارغة للإبقاء على الحالية</small></span><input type="password" value={draft.password} onChange={(event) => setTeacherAccountDrafts((current) => ({ ...current, [selectedTeacherAccountId]: { ...draft, password: event.target.value } }))} minLength={8} autoComplete="new-password" /></label>
                      <label className="checkbox-label"><input type="checkbox" checked={draft.isActive} onChange={(event) => setTeacherAccountDrafts((current) => ({ ...current, [selectedTeacherAccountId]: { ...draft, isActive: event.target.checked } }))} /> حساب المدرس فعال</label>
                      <div className="student-directory-actions">
                        <button type="submit" className="action-button primary" disabled={savingTeacherAccountId === selectedTeacherAccountId}>{savingTeacherAccountId === selectedTeacherAccountId ? 'جارٍ الحفظ...' : 'حفظ التعديلات'}</button>
                      </div>
                    </form>
                  );
                })() : (
                  <div className="loading-box">{teacherAccountRows.length ? 'اختر مدرسًا من القائمة لتعديل بياناته، أو أضف مدرسًا جديدًا.' : 'لا يوجد مدرسون بعد. أضف أول مدرس من الزر أعلاه.'}</div>
                )}

              </>
            )}
          </section>
        )}

        {supervisorLoggedIn && selectedFeature === 'exam_staff' && (
          <ExamStaffManagement supervisorUsername={supervisorUsername} supervisorPassword={supervisorPassword} />
        )}

        {supervisorLoggedIn && selectedFeature === 'teacher_management' && (
          <section className="admin-dashboard-panel teacher-account-management">
            <div className="admin-dashboard-heading">
              <div>
                <span className="feature-panel-kicker">إدارة أكاديمية</span>
                <h1>المدرسون والمواد</h1>
                <p>أضف المدرسين، ثم اربط كل مادة بمدرس والسنة الدراسية المناسبة.</p>
              </div>
              <button type="button" className="action-button primary" onClick={() => void refreshAcademicManagement()} disabled={academicManagementLoading}>
                {academicManagementLoading ? 'جارٍ التحديث...' : 'تحديث القائمة'}
              </button>
            </div>
            <p className="teacher-account-setup-hint">شغّل ملف <code>supabase-academic-management.sql</code> في محرر SQL في Supabase قبل البدء.</p>
            {academicManagementNotice && <p className={`teacher-account-notice ${academicManagementNoticeType}`} role={academicManagementNoticeType === 'error' ? 'alert' : 'status'}>{academicManagementNotice}</p>}
            {academicManagementLoading ? <div className="loading-box">جارٍ تحميل البيانات الأكاديمية...</div> : (
              <>
                <form className="teacher-account-card teacher-management-form" onSubmit={(event) => void saveAcademicTeacher(event)}>
                  <h2>{teacherDraft.id ? 'تعديل بيانات المدرس' : 'إضافة مدرس جديد'}</h2>
                  <label><span>الاسم الكامل للمدرس</span><input value={teacherDraft.name} onChange={(event) => setTeacherDraft((current) => ({ ...current, name: event.target.value }))} maxLength={160} autoComplete="name" placeholder="مثال: أحمد محمد علي" required /></label>
                  <label><span>اسم المستخدم</span><input value={teacherDraft.username} onChange={(event) => setTeacherDraft((current) => ({ ...current, username: event.target.value }))} minLength={3} maxLength={80} autoComplete="username" placeholder={teacherDraft.id ? 'اتركه فارغًا للإبقاء على الحالي' : '3 محارف على الأقل'} required={!teacherDraft.id} /></label>
                  <label><span>كلمة المرور {teacherDraft.id && <small>اتركها فارغة للإبقاء على الحالية</small>}</span><input type="password" value={teacherDraft.password} onChange={(event) => setTeacherDraft((current) => ({ ...current, password: event.target.value }))} minLength={8} autoComplete="new-password" placeholder={teacherDraft.id ? 'أدخل كلمة جديدة عند الحاجة' : '8 محارف على الأقل'} required={!teacherDraft.id} /></label>
                  <label className="checkbox-label"><input type="checkbox" checked={teacherDraft.isActive} onChange={(event) => setTeacherDraft((current) => ({ ...current, isActive: event.target.checked }))} /> حساب المدرس فعال</label>
                  <div className="student-directory-actions">
                    <button type="submit" className="action-button primary" disabled={academicManagementSaving}>{academicManagementSaving ? 'جارٍ الحفظ...' : teacherDraft.id ? 'حفظ بيانات المدرس' : 'إنشاء حساب المدرس'}</button>
                    {teacherDraft.id && <button type="button" className="action-button" onClick={() => setTeacherDraft({ id: '', name: '', username: '', password: '', isActive: true })}>إلغاء التعديل</button>}
                  </div>
                </form>
                <div className="teacher-account-list">
                  {academicTeachers.map((teacher) => (
                    <article className="teacher-account-card" key={teacher.id}>
                      <div className="teacher-account-card-heading">
                        <strong>{teacher.teacher_name}</strong>
                        <span>{teacher.is_active ? 'الحساب فعال' : 'الحساب غير فعال'} · اسم المستخدم: {teacher.login_username || 'لم يُعيّن بعد'}</span>
                      </div>
                      <div className="student-directory-actions">
                        <button type="button" className="action-button" onClick={() => setTeacherDraft({ id: teacher.id, name: teacher.teacher_name, username: teacher.login_username ?? '', password: '', isActive: teacher.is_active })}>تعديل الحساب</button>
                        <button type="button" className="action-button" onClick={() => void toggleTeacherGrades(teacher.id)} disabled={loadingTeacherGradesId === teacher.id}>
                          {loadingTeacherGradesId === teacher.id ? 'جارٍ تحميل العلامات...' : expandedTeacherGradesId === teacher.id ? 'إخفاء العلامات' : 'العلامات المدخلة'}
                        </button>
                        <button type="button" className="action-button danger" disabled={academicManagementSaving} onClick={() => {
                          if (window.confirm(`سيؤدي حذف ${teacher.teacher_name} إلى حذف المواد ومواعيد برنامجه. هل تريد المتابعة؟`)) {
                            void runAcademicAction({ action: 'delete-teacher', id: teacher.id }, 'تم حذف المدرس وارتباطاته.');
                          }
                        }}>حذف</button>
                      </div>
                      {expandedTeacherGradesId === teacher.id && (
                        <div className="teacher-grades-review" aria-live="polite">
                          <h3>العلامات التي أدخلها {teacher.teacher_name}</h3>
                          {!teacherGradesById[teacher.id]?.length ? (
                            <p>لم يُدخل هذا المدرس أي علامات بعد.</p>
                          ) : (
                            <div className="teacher-grades-review-list">
                              {teacherGradesById[teacher.id].map((grade) => (
                                <article className="teacher-grades-review-row" key={grade.id}>
                                  <strong>{grade.studentName}</strong>
                                  <span>الرقم الجامعي: {grade.studentId}</span>
                                  <span>{grade.subject}</span>
                                  <span>{grade.component}: <b>{grade.score}</b> / {grade.maxScore}</span>
                                  <small>{grade.updatedAt ? new Date(grade.updatedAt).toLocaleString('ar') : 'وقت الإدخال غير متوفر'}</small>
                                </article>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </article>
                  ))}
                  {!academicTeachers.length && <div className="loading-box">لم تتم إضافة مدرسين بعد. استخدم النموذج أعلاه لإنشاء أول حساب.</div>}
                </div>

                <form className="teacher-account-card" onSubmit={(event) => void saveAcademicSubject(event)}>
                  <h2>{subjectDraft.id ? 'تعديل المادة' : 'إضافة مادة وإسنادها'}</h2>
                  <label><span>اسم المادة</span><input value={subjectDraft.name} onChange={(event) => setSubjectDraft((current) => ({ ...current, name: event.target.value }))} maxLength={160} required /></label>
                  <label><span>السنة الدراسية</span>
                    <select value={subjectDraft.studentYear} onChange={(event) => setSubjectDraft((current) => ({ ...current, studentYear: event.target.value }))}>
                      {yearOptions.map((year) => <option key={year} value={year}>{year}</option>)}
                    </select>
                  </label>
                  <label><span>المدرس المسؤول</span>
                    <select value={subjectDraft.teacherId} onChange={(event) => setSubjectDraft((current) => ({ ...current, teacherId: event.target.value }))} required>
                      <option value="">اختر المدرس</option>
                      {academicTeachers.filter((teacher) => teacher.is_active).map((teacher) => <option key={teacher.id} value={teacher.id}>{teacher.teacher_name}</option>)}
                    </select>
                  </label>
                  <div className="student-directory-actions">
                    <button type="submit" className="action-button primary" disabled={academicManagementSaving || !academicTeachers.length}>{subjectDraft.id ? 'حفظ المادة' : 'إضافة المادة'}</button>
                    {subjectDraft.id && <button type="button" className="action-button" onClick={() => setSubjectDraft({ id: '', name: '', studentYear: 'أولى', teacherId: '' })}>إلغاء</button>}
                  </div>
                </form>
                <div className="teacher-account-list">
                  {academicSubjects.map((subject) => {
                    const assignedTeacher = academicTeachers.find((teacher) => teacher.id === subject.teacher_id);
                    return (
                      <article className="teacher-account-card" key={subject.id}>
                        <div className="teacher-account-card-heading"><strong>{subject.name}</strong><span>{subject.student_year} · {assignedTeacher?.teacher_name ?? 'مدرس غير محدد'}</span></div>
                        <div className="student-directory-actions">
                          <button type="button" className="action-button" onClick={() => setSubjectDraft({ id: subject.id, name: subject.name, studentYear: subject.student_year, teacherId: subject.teacher_id })}>تعديل</button>
                          <button type="button" className="action-button danger" disabled={academicManagementSaving} onClick={() => {
                            if (window.confirm(`هل تريد حذف المادة ${subject.name}؟`)) {
                              void runAcademicAction({ action: 'delete-subject', id: subject.id }, 'تم حذف المادة وإسنادها.');
                            }
                          }}>حذف</button>
                        </div>
                      </article>
                    );
                  })}
                </div>

                <form className="teacher-account-card" onSubmit={(event) => void saveAcademicStudentStatus(event)}>
                  <h2>حالة طالب في مادة السنة الأولى</h2>
                  <label><span>الطالب</span>
                    <select value={studentStatusDraft.studentId} onChange={(event) => setStudentStatusDraft((current) => ({ ...current, studentId: event.target.value }))} required>
                      <option value="">اختر الطالب</option>
                      {academicStudents.map((student) => <option key={student.id} value={student.id}>{student.name || 'طالب'} — {student.id} — السنة {student.year}</option>)}
                    </select>
                  </label>
                  <label><span>المادة</span>
                    <select value={studentStatusDraft.subjectId} onChange={(event) => setStudentStatusDraft((current) => ({ ...current, subjectId: event.target.value }))} required>
                      <option value="">اختر المادة</option>
                      {academicSubjects.filter((subject) => subject.student_year === 'أولى').map((subject) => <option key={subject.id} value={subject.id}>{subject.name}</option>)}
                    </select>
                  </label>
                  <label><span>حالة المادة</span>
                    <select value={studentStatusDraft.status} onChange={(event) => setStudentStatusDraft((current) => ({ ...current, status: event.target.value as 'حامل' | 'مرفع' }))}>
                      <option value="حامل">حامل</option>
                      <option value="مرفع">مرفع</option>
                    </select>
                  </label>
                  <label className="checkbox-label">
                    <input type="checkbox" checked={studentStatusDraft.hasPreviousCoursework} onChange={(event) => setStudentStatusDraft((current) => ({ ...current, hasPreviousCoursework: event.target.checked, previousCourseworkScore: event.target.checked ? current.previousCourseworkScore : '' }))} />
                    لديه درجة أعمال سابقة
                  </label>
                  {studentStatusDraft.hasPreviousCoursework && (
                    <label><span>درجة الأعمال السابقة</span>
                      <input type="number" min="0" max="1000" step="0.01" value={studentStatusDraft.previousCourseworkScore} onChange={(event) => setStudentStatusDraft((current) => ({ ...current, previousCourseworkScore: event.target.value }))} required />
                    </label>
                  )}
                  <div className="student-directory-actions">
                    <button type="submit" className="action-button primary" disabled={academicManagementSaving}>حفظ حالة الطالب</button>
                  </div>
                </form>

                <div className="teacher-account-list">
                  <article className="teacher-account-card">
                    <div className="teacher-account-card-heading"><strong>الحالات المسجلة للمواد</strong><span>{academicStudentStatuses.length} حالة</span></div>
                    {academicStudentStatuses.map((item) => {
                      const student = academicStudents.find((candidate) => candidate.id === item.student_id);
                      const subject = academicSubjects.find((candidate) => candidate.id === item.subject_id);
                      return (
                        <div className="teacher-grades-review-row" key={`${item.student_id}-${item.subject_id}`}>
                          <strong>{student?.name || item.student_id}</strong>
                          <span>الرقم الجامعي: {item.student_id}</span>
                          <span>{subject?.name || 'مادة غير معروفة'} — {item.status}</span>
                          <span>{item.has_previous_coursework ? `أعمال سابقة: ${item.previous_coursework_score ?? 'غير محددة'}` : 'لا توجد أعمال سابقة'}</span>
                          <button type="button" className="action-button danger" onClick={() => void runAcademicAction({
                            action: 'delete-student-subject-status',
                            studentId: item.student_id,
                            subjectId: item.subject_id,
                          }, 'تم حذف حالة الطالب في المادة.')}>حذف الحالة</button>
                        </div>
                      );
                    })}
                    {!academicStudentStatuses.length && <p>لم تُسجل حالات حمل أو رفع بعد.</p>}
                  </article>
                </div>
              </>
            )}
          </section>
        )}

        {supervisorLoggedIn && selectedFeature === 'class_schedule' && (
          <section className="admin-dashboard-panel teacher-account-management">
            <div className="admin-dashboard-heading">
              <div>
                <span className="feature-panel-kicker">إدارة أكاديمية</span>
                <h1>الفئات وبرنامج الدوام</h1>
                <p>تظهر الفئات ومواعيد البرنامج للطلاب الذين تنتمي سجلاتهم إلى السنة الدراسية نفسها فقط.</p>
              </div>
              <button type="button" className="action-button primary" onClick={() => void refreshAcademicManagement()} disabled={academicManagementLoading}>
                {academicManagementLoading ? 'جارٍ التحديث...' : 'تحديث القائمة'}
              </button>
            </div>
            {academicManagementNotice && <p className={`teacher-account-notice ${academicManagementNoticeType}`} role={academicManagementNoticeType === 'error' ? 'alert' : 'status'}>{academicManagementNotice}</p>}
            {academicManagementLoading ? <div className="loading-box">جارٍ تحميل الفئات والبرنامج...</div> : (
              <>
                <form className="teacher-account-card" onSubmit={(event) => void saveAcademicClass(event)}>
                  <h2>{classDraft.id ? 'تعديل الفئة' : 'إضافة فئة'}</h2>
                  <label><span>اسم الفئة</span><input value={classDraft.name} onChange={(event) => setClassDraft((current) => ({ ...current, name: event.target.value }))} maxLength={80} required /></label>
                  <label><span>السنة الدراسية</span>
                    <select value={classDraft.studentYear} onChange={(event) => setClassDraft((current) => ({ ...current, studentYear: event.target.value }))}>
                      {yearOptions.map((year) => <option key={year} value={year}>{year}</option>)}
                    </select>
                  </label>
                  <label><span>السعة القصوى <small>اتركها فارغة إذا لم توجد سعة محددة</small></span><input type="number" min="0" value={classDraft.capacity} onChange={(event) => setClassDraft((current) => ({ ...current, capacity: event.target.value }))} /></label>
                  <div className="student-directory-actions">
                    <button type="submit" className="action-button primary" disabled={academicManagementSaving}>{classDraft.id ? 'حفظ الفئة' : 'إضافة الفئة'}</button>
                    {classDraft.id && <button type="button" className="action-button" onClick={() => setClassDraft({ id: '', name: '', studentYear: 'أولى', capacity: '' })}>إلغاء</button>}
                  </div>
                </form>
                <div className="teacher-account-list">
                  {academicClasses.map((academicClass) => (
                    <article className="teacher-account-card" key={academicClass.id}>
                      <div className="teacher-account-card-heading"><strong>{academicClass.name}</strong><span>{academicClass.student_year} · السعة: {academicClass.capacity ?? 'غير محددة'}</span></div>
                      <div className="student-directory-actions">
                        <button type="button" className="action-button" onClick={() => setClassDraft({ id: academicClass.id, name: academicClass.name, studentYear: academicClass.student_year, capacity: academicClass.capacity === null ? '' : String(academicClass.capacity) })}>تعديل</button>
                        <button type="button" className="action-button danger" disabled={academicManagementSaving} onClick={() => {
                          if (window.confirm(`هل تريد حذف الفئة ${academicClass.name}؟`)) {
                            void runAcademicAction({ action: 'delete-class', id: academicClass.id }, 'تم حذف الفئة.');
                          }
                        }}>حذف</button>
                      </div>
                    </article>
                  ))}
                </div>

                <form className="teacher-account-card" onSubmit={(event) => void saveAcademicSchedule(event)}>
                  <h2>{scheduleDraft.id ? 'تعديل موعد البرنامج' : 'إضافة موعد للبرنامج'}</h2>
                  <label><span>السنة الدراسية</span>
                    <select value={scheduleDraft.studentYear} onChange={(event) => setScheduleDraft((current) => ({ ...current, studentYear: event.target.value, subject: '', teacherId: '' }))} required>
                      <option value="">اختر السنة</option>
                      {yearOptions.map((year) => <option key={year} value={year}>{year}</option>)}
                    </select>
                  </label>
                  <label><span>المادة والمدرس</span>
                    <select value={scheduleDraft.subject} onChange={(event) => {
                      const assignment = academicSubjects.find((item) => item.student_year === scheduleDraft.studentYear && item.name === event.target.value);
                      setScheduleDraft((current) => ({ ...current, subject: event.target.value, teacherId: assignment?.teacher_id ?? '' }));
                    }} required>
                      <option value="">اختر مادة مسندة</option>
                      {academicSubjects.filter((item) => item.student_year === scheduleDraft.studentYear).map((item) => (
                        <option key={item.id} value={item.name}>{item.name} — {academicTeachers.find((teacher) => teacher.id === item.teacher_id)?.teacher_name ?? 'مدرس'}</option>
                      ))}
                    </select>
                  </label>
                  <label><span>اليوم</span><select value={scheduleDraft.day} onChange={(event) => setScheduleDraft((current) => ({ ...current, day: event.target.value }))}>{scheduleDayOptions.map((day) => <option key={day} value={day}>{day}</option>)}</select></label>
                  <div className="student-directory-actions">
                    <label><span>من</span><input type="time" value={scheduleDraft.startTime} onChange={(event) => setScheduleDraft((current) => ({ ...current, startTime: event.target.value }))} required /></label>
                    <label><span>إلى</span><input type="time" value={scheduleDraft.endTime} onChange={(event) => setScheduleDraft((current) => ({ ...current, endTime: event.target.value }))} required /></label>
                  </div>
                  <label><span>الفئة <small>اتركها فارغة لتكون الحصة لكل الفئات في السنة</small></span>
                    <select value={scheduleDraft.groupName} onChange={(event) => setScheduleDraft((current) => ({ ...current, groupName: event.target.value }))}>
                      <option value="">كل الفئات</option>
                      {academicClasses.filter((item) => item.student_year === scheduleDraft.studentYear).map((item) => <option key={item.id} value={item.name}>{item.name}</option>)}
                    </select>
                  </label>
                  <label><span>نوع الحصة</span><input value={scheduleDraft.type} onChange={(event) => setScheduleDraft((current) => ({ ...current, type: event.target.value }))} maxLength={80} /></label>
                  <label><span>القاعة</span><input value={scheduleDraft.location} onChange={(event) => setScheduleDraft((current) => ({ ...current, location: event.target.value }))} maxLength={160} /></label>
                  <div className="student-directory-actions">
                    <button type="submit" className="action-button primary" disabled={academicManagementSaving || !academicSubjects.some((item) => item.student_year === scheduleDraft.studentYear)}>{scheduleDraft.id ? 'حفظ الموعد' : 'إضافة الموعد'}</button>
                    {scheduleDraft.id && <button type="button" className="action-button" onClick={() => setScheduleDraft((current) => ({ ...current, id: '', startTime: '', endTime: '', location: '', groupName: '' }))}>إلغاء</button>}
                  </div>
                </form>
                <div className="teacher-account-list">
                  {academicSchedule.map((item) => (
                    <article className="teacher-account-card" key={item.id}>
                      <div className="teacher-account-card-heading"><strong>{item.subject} · {item.student_year || 'سنة غير محددة'}</strong><span>{item.day} · {item.start_time}–{item.end_time} · {item.group_name || 'كل الفئات'} · {item.location || 'دون قاعة'}</span></div>
                      <div className="student-directory-actions">
                        <button type="button" className="action-button" onClick={() => setScheduleDraft({
                          id: item.id,
                          studentYear: item.student_year ?? '',
                          subject: item.subject,
                          teacherId: item.teacher_id ?? '',
                          day: item.day,
                          startTime: item.start_time,
                          endTime: item.end_time,
                          type: item.type || 'محاضرة',
                          location: item.location || '',
                          groupName: item.group_name || '',
                        })}>تعديل</button>
                        <button type="button" className="action-button danger" disabled={academicManagementSaving} onClick={() => {
                          if (window.confirm(`هل تريد حذف موعد ${item.subject}؟`)) {
                            void runAcademicAction({ action: 'delete-schedule', id: item.id }, 'تم حذف الموعد.');
                          }
                        }}>حذف</button>
                      </div>
                    </article>
                  ))}
                </div>
              </>
            )}
          </section>
        )}

        {supervisorLoggedIn && selectedFeature === 'profile' && (
          <section className="admin-dashboard-panel">
            <div className="admin-dashboard-heading">
              <div>
                <span className="feature-panel-kicker">بيانات الحساب</span>
                <h1>تعديل بيانات المشرف</h1>
                <p>المستخدم الحالي: {supervisorUsername}</p>
              </div>
            </div>
            <form className="supervisor-profile-form" onSubmit={handleSupervisorProfileSubmit}>
              <label htmlFor="supervisor-current-password">كلمة المرور الحالية</label>
              <input id="supervisor-current-password" type="password" value={supervisorProfileForm.currentPassword} onChange={(event) => setSupervisorProfileForm({ ...supervisorProfileForm, currentPassword: event.target.value })} autoComplete="current-password" required />
              <label htmlFor="supervisor-new-password">كلمة المرور الجديدة</label>
              <input id="supervisor-new-password" type="password" value={supervisorProfileForm.newPassword} onChange={(event) => setSupervisorProfileForm({ ...supervisorProfileForm, newPassword: event.target.value })} autoComplete="new-password" minLength={6} required />
              <label htmlFor="supervisor-confirm-password">تأكيد كلمة المرور الجديدة</label>
              <input id="supervisor-confirm-password" type="password" value={supervisorProfileForm.confirmPassword} onChange={(event) => setSupervisorProfileForm({ ...supervisorProfileForm, confirmPassword: event.target.value })} autoComplete="new-password" minLength={6} required />
              <button type="submit" className="action-button primary" disabled={supervisorProfileLoading}>
                {supervisorProfileLoading ? 'جاري الحفظ...' : 'حفظ كلمة المرور الجديدة'}
              </button>
            </form>
          </section>
        )}

        {supervisorLoggedIn && selectedFeature === 'admin' && (
          <section className="admin-dashboard-panel">
            <div className="admin-dashboard-heading">
              <div>
                <span className="feature-panel-kicker">صلاحيات الدرجة {supervisorDegree}</span>
                <h1>إدارة الحضور والإنذارات</h1>
                <p>ابحث عن أي طالب، راجع سجله الكامل، وعدّل حالة الحضور أو تفاصيل الغياب.</p>
              </div>
              <button type="button" className="action-button primary" onClick={() => void refreshAdminData()} disabled={adminLoading}>
                {adminLoading ? 'جاري التحديث...' : 'تحديث البيانات'}
              </button>
            </div>

            <div className="admin-filter-grid">
              <div className="field-group">
                <label htmlFor="admin-search">بحث بالاسم أو الرقم الجامعي</label>
                <input id="admin-search" value={adminSearch} onChange={(event) => setAdminSearch(event.target.value)} placeholder="اكتب اسم الطالب أو رقمه" />
              </div>
              <div className="field-group">
                <label htmlFor="admin-course">المادة</label>
                <select id="admin-course" value={adminCourseFilter} onChange={(event) => setAdminCourseFilter(event.target.value)}>
                  <option value="">كل المواد</option>
                  {Array.from(new Set([...adminAttendance, ...adminWarnings].map(getAdminRecordCourse).filter(Boolean))).map((course) => <option key={course} value={course}>{course}</option>)}
                </select>
              </div>
              <div className="field-group">
                <label htmlFor="admin-year">السنة الدراسية</label>
                <select id="admin-year" value={adminYearFilter} onChange={(event) => setAdminYearFilter(event.target.value)}>
                  <option value="">كل السنوات</option>
                  {Array.from(new Set(Object.values(adminStudentYears).filter(Boolean))).sort().map((year) => <option key={year} value={year}>{year}</option>)}
                </select>
              </div>
              <div className="field-group">
                <label htmlFor="admin-class">الفئة</label>
                <select id="admin-class" value={adminClassFilter} onChange={(event) => setAdminClassFilter(event.target.value)}>
                  <option value="">كل الفئات</option>
                  {Array.from(new Set(Object.values(adminStudentClasses).filter(Boolean))).sort().map((className) => <option key={className} value={className}>{className}</option>)}
                </select>
              </div>
              <div className="field-group">
                <label htmlFor="admin-from">من تاريخ</label>
                <input id="admin-from" type="date" value={adminDateFrom} onChange={(event) => setAdminDateFrom(event.target.value)} />
              </div>
              <div className="field-group">
                <label htmlFor="admin-to">إلى تاريخ</label>
                <input id="admin-to" type="date" value={adminDateTo} onChange={(event) => setAdminDateTo(event.target.value)} />
              </div>
            </div>

            <div className="admin-export-panel">
              <div>
                <span className="feature-panel-kicker">تفقدات جاهزة للطباعة</span>
                <h2>تنزيل كشف حضور وغياب</h2>
                <p>اختر جلسة محددة، مادة، أو تاريخًا ثم نزّل ملف Excel أو افتح كشفًا جاهزًا للطباعة.</p>
              </div>
              <div className="admin-export-controls">
                <select aria-label="نطاق تنزيل التفقدات" value={attendanceExportScope} onChange={(event) => setAttendanceExportScope(event.target.value as 'all' | 'course' | 'date' | 'session')}>
                  <option value="all">كل الجلسات المحفوظة</option>
                  <option value="course">مادة محددة</option>
                  <option value="date">تاريخ محدد</option>
                  <option value="session">جلسة محددة</option>
                </select>
                {attendanceExportScope === 'course' && (
                  <select value={attendanceExportCourse} onChange={(event) => setAttendanceExportCourse(event.target.value)}>
                    <option value="">اختر المادة</option>
                    {exportableAttendanceCourses.map((course) => <option value={course} key={course}>{course}</option>)}
                  </select>
                )}
                {attendanceExportScope === 'date' && (
                  <select value={attendanceExportDate} onChange={(event) => setAttendanceExportDate(event.target.value)}>
                    <option value="">اختر التاريخ</option>
                    {exportableAttendanceDates.map((date) => <option value={date} key={date}>{date}</option>)}
                  </select>
                )}
                {attendanceExportScope === 'session' && (
                  <select value={attendanceExportSessionId} onChange={(event) => setAttendanceExportSessionId(event.target.value)}>
                    <option value="">اختر الجلسة</option>
                    {exportableAttendanceSessionsForDate.map((session) => (
                      <option value={session.id} key={session.id}>{session.course} - الفئة {session.classValue} - {session.sessionDate}</option>
                    ))}
                  </select>
                )}
                <button type="button" className="action-button primary" disabled={attendanceExporting || !exportableAttendanceSessions.length} onClick={() => void downloadAttendanceSessionsExcel()}>
                  {attendanceExporting ? 'جارٍ التجهيز...' : 'تنزيل Excel'}
                </button>
                <button type="button" className="action-button" disabled={attendanceExporting || !exportableAttendanceSessions.length} onClick={() => void printAttendanceSessions()}>
                  طباعة / حفظ PDF
                </button>
              </div>
            </div>

            <div className="admin-view-tabs">
              {([
                ['all', 'الكل'],
                ['present', 'حضور'],
                ['absent', 'غياب'],
              ] as const).map(([value, label]) => (
                <button key={value} type="button" className={adminRecordType === value ? 'active' : ''} onClick={() => setAdminRecordType(value)}>{label}</button>
              ))}
            </div>

            <div className="admin-stats-row">
              <span>سجلات الحضور: <strong>{filteredAdminAttendance.length}</strong></span>
              <span>الإنذارات: <strong>{filteredAdminWarnings.length}</strong></span>
              <span>طلاب مطابقون: <strong>{adminStudentIds.length}</strong></span>
            </div>

            <div className="admin-table-section">
              <h2>ملخص الحضور والغياب للطلاب</h2>
              <div className="admin-data-table-wrap">
                <table className="admin-data-table">
                  <thead><tr><th>التسلسل</th><th>الطالب</th><th>الرقم الجامعي</th><th>السنة</th><th>الفئة</th><th>الحضور</th><th>الغياب</th></tr></thead>
                  <tbody>
                    {adminStudentSummary.map((student, index) => (
                      <tr key={student.studentId}>
                        <td>{index + 1}</td><td>{student.name}</td><td>{student.studentId}</td><td>{student.year || 'غير محددة'}</td><td>{student.className || 'بدون فئة'}</td>
                        <td><strong className="present-count">{student.present}</strong></td><td><strong className="absence-count">{student.absent}</strong></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {!adminStudentSummary.length && <p>لا توجد سجلات مطابقة للفلاتر المحددة.</p>}
            </div>

            <div className="admin-table-section">
              <h2>جدول الحضور والغياب</h2>
              <div className="admin-data-table-wrap">
                <table className="admin-data-table">
                  <thead><tr><th>الطالب</th><th>الرقم الجامعي</th><th>المادة</th><th>التاريخ</th><th>الحالة</th><th>تغيير الحالة</th><th>حذف</th></tr></thead>
                  <tbody>
                    {adminCombinedRecords.slice(0, 100).map(({ record, kind, status }, index) => (
                      <tr key={`${kind}-${getAdminRecordId(record)}-${index}`}>
                        <td>{getAdminStudentName(record)}</td>
                        <td>{String(getAdminRecordValue(record, ['الرقم الجامعي', 'student_id', 'studentId']))}</td>
                        <td>{getAdminRecordCourse(record) || 'غير محددة'}</td>
                        <td>{getAdminRecordDate(record)}</td>
                        <td>
                          <div className="attendance-status-cell">
                            <span className={`attendance-status-badge ${status === 'حاضر' ? 'present' : 'absent'}`}>{status}</span>
                            <small>عدد غيابات الطالب: <strong>{getAdminAbsenceCount(record)}</strong></small>
                          </div>
                        </td>
                        <td>
                          {kind === 'warning'
                            ? <button type="button" className="action-button primary" disabled={adminLoading} onClick={() => void handleWarningToAttendance(record)}>تغيير إلى حضور</button>
                            : <button type="button" className={`action-button ${status === 'حاضر' ? 'warning' : 'primary'}`} disabled={adminLoading} onClick={() => void handleAttendanceStatus(record, status === 'حاضر' ? 'غائب' : 'حاضر', status === 'حاضر' ? 'غياب مبرر' : '')}>{status === 'حاضر' ? 'تغيير إلى غياب' : 'تغيير إلى حضور'}</button>}
                        </td>
                        <td>
                          <button type="button" className="action-button danger" disabled={adminLoading} onClick={() => kind === 'warning' ? void handleDeleteWarning(record) : void handleDeleteAttendance(record)}>
                            حذف
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {!adminCombinedRecords.length && <p>لا توجد سجلات مطابقة للفلاتر المحددة.</p>}
            </div>
          </section>
        )}

        {supervisorLoggedIn && selectedFeature === 'create_student' && (
          <section className="admin-dashboard-panel">
            <div className="admin-dashboard-heading">
              <div>
                <span className="feature-panel-kicker">إنشاء حساب</span>
                <h1>إنشاء حساب طالب</h1>
                <p>هذه الوظيفة مخصصة لمشرفي الدرجة 2 فقط لإنشاء حساب لطالب جديد.</p>
              </div>
            </div>

            <form className="admin-supervisor-form" onSubmit={(event) => {
              event.preventDefault();
              void createStudentAccount();
            }}>
              <input value={newStudentForm['الرقم الجامعي'] ?? ''} onChange={(event) => setNewStudentForm({ ...newStudentForm, 'الرقم الجامعي': event.target.value })} placeholder="الرقم الجامعي" required />
              <div className="student-password-field">
                <input
                  aria-label="كلمة مرور الطالب"
                  value={newStudentForm['كلمة السر'] ?? ''}
                  onChange={(event) => setNewStudentForm({ ...newStudentForm, 'كلمة السر': event.target.value })}
                  placeholder="كلمة السر"
                  type={showNewStudentPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                />
                <button type="button" className="action-button" onClick={() => setShowNewStudentPassword((visible) => !visible)} aria-label={showNewStudentPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}>
                  {showNewStudentPassword ? <EyeOff size={17} aria-hidden="true" /> : <Eye size={17} aria-hidden="true" />}
                  <span>{showNewStudentPassword ? 'إخفاء' : 'إظهار'}</span>
                </button>
              </div>
              <input value={newStudentForm['اسم الطالب'] ?? ''} onChange={(event) => setNewStudentForm({ ...newStudentForm, 'اسم الطالب': event.target.value })} placeholder="اسم الطالب" required />
              <input value={newStudentForm['اسم الاب'] ?? ''} onChange={(event) => setNewStudentForm({ ...newStudentForm, 'اسم الاب': event.target.value })} placeholder="اسم الأب" required />
              <input value={newStudentForm['الكنية'] ?? ''} onChange={(event) => setNewStudentForm({ ...newStudentForm, 'الكنية': event.target.value })} placeholder="الكنية" required />
              <select value={newStudentForm['الفئة'] ?? ''} onChange={(event) => setNewStudentForm({ ...newStudentForm, 'الفئة': event.target.value })}>
                <option value="">بدون فئة (اختياري)</option>
                {getClassOptionsForYear(academicClasses, academicManagementLoaded, newStudentForm['السنه الدراسية'] ?? '').map((className) => <option key={className} value={className}>{className}</option>)}
              </select>
              <select value={newStudentForm['السنه الدراسية'] ?? ''} onChange={(event) => setNewStudentForm({ ...newStudentForm, 'السنه الدراسية': event.target.value })} required>
                <option value="">اختر السنة</option>
                {allowedStudentYears.map((year) => <option key={year} value={year}>{year}</option>)}
              </select>
              <input value={newStudentForm['القسم'] ?? defaultStudentSection} readOnly />
              <input value={newStudentForm['رقم الهاتف'] ?? ''} onChange={(event) => setNewStudentForm({ ...newStudentForm, 'رقم الهاتف': event.target.value })} placeholder="رقم الهاتف" required />
              <input value={newStudentForm['البريد الإلكتروني'] ?? ''} onChange={(event) => setNewStudentForm({ ...newStudentForm, 'البريد الإلكتروني': event.target.value })} placeholder="البريد الإلكتروني" type="email" required />
              <input value={newStudentForm['نوع التسجيل'] ?? 'جديد'} onChange={(event) => setNewStudentForm({ ...newStudentForm, 'نوع التسجيل': event.target.value })} placeholder="نوع التسجيل" />
              <textarea value={newStudentForm['ملاحظة'] ?? ''} onChange={(event) => setNewStudentForm({ ...newStudentForm, 'ملاحظة': event.target.value })} placeholder="ملاحظة" rows={3} />
              <div className="admin-record-actions">
                <button type="submit" className="action-button primary">حفظ الحساب</button>
                <button type="button" className="action-button warning" onClick={() => { setShowCreateStudentForm(false); setNewStudentForm({ ...newStudentForm, 'القسم': defaultStudentSection }); }}>إلغاء</button>
              </div>
            </form>
          </section>
        )}

        {supervisorLoggedIn && selectedFeature === 'degree4_students' && supervisorDegree === '4' && (
          <DegreeFourStudentManagement
            supervisorUsername={supervisorUsername}
            supervisorPassword={supervisorPassword}
            supervisorDegree={supervisorDegree}
          />
        )}

        {supervisorLoggedIn && selectedFeature === 'support_tickets' && supervisorDegree === '1' && (
          <DegreeFourStudentManagement
            supervisorUsername={supervisorUsername}
            supervisorPassword={supervisorPassword}
            supervisorDegree={supervisorDegree}
          />
        )}

        {supervisorLoggedIn && selectedFeature === 'students' && (
          <section className="student-management-panel">
            <div className="student-management-header">
              <div>
                <span className="feature-panel-kicker">إدارة الطلاب</span>
                <h1>قائمة الطلاب</h1>
                <p>بحث، فلترة، إنشاء حساب، وتعديل بيانات الطلاب من شاشة واحدة.</p>
              </div>
              <button type="button" className="action-button primary" onClick={() => void refreshStudentDirectory()} disabled={studentDirectoryLoading}>
                {studentDirectoryLoading ? 'جاري التحديث...' : 'تحديث الطلاب'}
              </button>
            </div>

            {normalizeSupervisorDegree(supervisorDegree) === '1' && (
              <StudentIdChangeLockSettings
                supervisorUsername={supervisorUsername}
                supervisorPassword={supervisorPassword}
              />
            )}

            <div className="student-management-toolbar">
              <div className="field-group">
                <label htmlFor="student-directory-search">بحث</label>
                <input id="student-directory-search" value={studentDirectorySearch} onChange={(event) => { setStudentDirectoryPage(0); setStudentDirectorySearch(event.target.value); }} placeholder="اسم الطالب، الرقم، الفئة أو القسم" />
              </div>
              <div className="field-group">
                <label htmlFor="student-directory-class">الفئة</label>
                <select id="student-directory-class" value={studentClassFilter} onChange={(event) => { setStudentDirectoryPage(0); setStudentClassFilter(event.target.value); }}>
                  <option value="">الكل</option>
                  {studentClassOptions.map((className) => (
                    <option key={className} value={className}>{className === 'بدون فئة' ? 'بدون فئة' : `فئة ${className}`}</option>
                  ))}
                </select>
              </div>
              <div className="field-group">
                <label htmlFor="student-directory-year">السنة</label>
                <select id="student-directory-year" value={studentYearFilter} onChange={(event) => { setStudentDirectoryPage(0); setStudentYearFilter(event.target.value); }}>
                  <option value="">كل السنوات</option>
                  {['أولى', 'ثانية'].map((year) => (
                    <option key={year} value={year}>{year}</option>
                  ))}
                </select>
              </div>
              <div className="field-group">
                <label htmlFor="student-directory-section">القسم</label>
                <select id="student-directory-section" value={studentSectionFilter} onChange={(event) => { setStudentDirectoryPage(0); setStudentSectionFilter(event.target.value); }}>
                  <option value="">كل الأقسام</option>
                  {['تعويضات أسنان', 'مساعد طبيب أسنان'].map((section) => (
                    <option key={section} value={section}>{section}</option>
                  ))}
                </select>
              </div>
            </div>

            {normalizeSupervisorDegree(supervisorDegree) === '1' && (
              <button
                type="button"
                className="action-button warning"
                onClick={() => openStudentWarning({
                  type: 'class',
                  className: studentClassFilter === 'بدون فئة' ? '' : studentClassFilter,
                  year: studentYearFilter || 'أولى',
                })}
              >
                إضافة إنذار لفئة
              </button>
            )}

            <div className="student-management-actions" style={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
              <button type="button" className="action-button" onClick={() => setShowStudentExportColumns((current) => !current)}>
                {showStudentExportColumns ? 'إخفاء أعمدة Excel' : 'اختيار أعمدة Excel'}
              </button>
              <button type="button" className="action-button primary" onClick={() => void exportFilteredStudents()} disabled={studentExporting}>
                {studentExporting ? 'جارٍ تجهيز Excel...' : 'تنزيل كل الطلاب حسب التصفية'}
              </button>
            </div>
            {showStudentExportColumns && (
              <div className="teacher-account-card" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
                {([
                  ['studentId', 'الرقم الجامعي'],
                  ['fullName', 'اسم الطالب'],
                  ['fatherName', 'اسم الأب'],
                  ['surname', 'الكنية'],
                  ['section', 'القسم'],
                  ['className', 'الفئة'],
                  ['year', 'السنة الدراسية'],
                  ['phone', 'رقم الهاتف'],
                  ['email', 'البريد الإلكتروني'],
                  ['registrationType', 'نوع التسجيل'],
                  ['note', 'ملاحظة'],
                  ['telegramChatId', 'Chat ID تلجرام'],
                ] as const).map(([key, label]) => (
                  <label className="checkbox-label" key={key}>
                    <input
                      type="checkbox"
                      checked={studentExportColumns[key]}
                      onChange={(event) => setStudentExportColumns((current) => ({ ...current, [key]: event.target.checked }))}
                    />
                    {label}
                  </label>
                ))}
              </div>
            )}

            {['1', '2'].includes(supervisorDegree) && (
              <div className="student-management-actions">
                <button type="button" className="action-button primary" onClick={() => setShowCreateStudentForm((state) => !state)}>
                  {showCreateStudentForm ? 'إغلاق' : 'إنشاء حساب طالب'}
                </button>
              </div>
            )}

            {showCreateStudentForm && (
              <form className="student-form-grid" onSubmit={(event) => {
                event.preventDefault();
                void createStudentAccount();
              }}>
                <input value={newStudentForm['الرقم الجامعي'] ?? ''} onChange={(event) => setNewStudentForm({ ...newStudentForm, 'الرقم الجامعي': event.target.value })} placeholder="الرقم الجامعي" required />
                <div className="student-password-field">
                  <input
                    aria-label="كلمة مرور الطالب"
                    value={newStudentForm['كلمة السر'] ?? ''}
                    onChange={(event) => setNewStudentForm({ ...newStudentForm, 'كلمة السر': event.target.value })}
                    placeholder="كلمة السر"
                    type={showNewStudentPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                  />
                  <button type="button" className="action-button" onClick={() => setShowNewStudentPassword((visible) => !visible)} aria-label={showNewStudentPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}>
                    {showNewStudentPassword ? <EyeOff size={17} aria-hidden="true" /> : <Eye size={17} aria-hidden="true" />}
                    <span>{showNewStudentPassword ? 'إخفاء' : 'إظهار'}</span>
                  </button>
                </div>
                <input value={newStudentForm['اسم الطالب'] ?? ''} onChange={(event) => setNewStudentForm({ ...newStudentForm, 'اسم الطالب': event.target.value })} placeholder="اسم الطالب" required />
                <input value={newStudentForm['اسم الاب'] ?? ''} onChange={(event) => setNewStudentForm({ ...newStudentForm, 'اسم الاب': event.target.value })} placeholder="اسم الأب" required />
                <input value={newStudentForm['الكنية'] ?? ''} onChange={(event) => setNewStudentForm({ ...newStudentForm, 'الكنية': event.target.value })} placeholder="الكنية" required />
                <select value={newStudentForm['الفئة'] ?? ''} onChange={(event) => setNewStudentForm({ ...newStudentForm, 'الفئة': event.target.value })}>
                  <option value="">بدون فئة (اختياري)</option>
                  {getClassOptionsForYear(academicClasses, academicManagementLoaded, newStudentForm['السنه الدراسية'] ?? '').map((className) => <option key={className} value={className}>{className}</option>)}
                </select>
                <select value={newStudentForm['السنه الدراسية'] ?? ''} onChange={(event) => setNewStudentForm({ ...newStudentForm, 'السنه الدراسية': event.target.value })} required>
                  <option value="">اختر السنة</option>
                  {allowedStudentYears.map((year) => <option key={year} value={year}>{year}</option>)}
                </select>
                <input value={newStudentForm['القسم'] ?? defaultStudentSection} readOnly />
                <input value={newStudentForm['رقم الهاتف'] ?? ''} onChange={(event) => setNewStudentForm({ ...newStudentForm, 'رقم الهاتف': event.target.value })} placeholder="رقم الهاتف" required />
                <input value={newStudentForm['البريد الإلكتروني'] ?? ''} onChange={(event) => setNewStudentForm({ ...newStudentForm, 'البريد الإلكتروني': event.target.value })} placeholder="البريد الإلكتروني" type="email" required />
                <input value={newStudentForm['نوع التسجيل'] ?? 'جديد'} onChange={(event) => setNewStudentForm({ ...newStudentForm, 'نوع التسجيل': event.target.value })} placeholder="نوع التسجيل" />
                <textarea value={newStudentForm['ملاحظة'] ?? ''} onChange={(event) => setNewStudentForm({ ...newStudentForm, 'ملاحظة': event.target.value })} placeholder="ملاحظة" rows={3} />
                <div className="student-form-actions">
                  <button type="submit" className="action-button primary">حفظ الحساب</button>
                  <button type="button" className="action-button warning" onClick={() => { setShowCreateStudentForm(false); setNewStudentForm({ ...newStudentForm, 'القسم': defaultStudentSection }); }}>إلغاء</button>
                </div>
              </form>
            )}

            <div className="student-management-summary">
              <span>العدد الكلي المطابق للتصفية: {studentDirectoryTotalCount}</span>
              <span>المعروض في هذه الصفحة: {studentDirectory.length}</span>
              <span>عامل التصفية الحالي: {studentClassFilter || 'الكل'}</span>
              <span>السنة: {studentYearFilter || 'كل السنوات'}</span>
            </div>

            <div className="student-management-grid">
              {studentDirectoryLoading ? (
                <div className="empty-state" role="status">جارٍ تحميل صفحة الطلاب...</div>
              ) : filteredStudentDirectory.length === 0 ? (
                <div className="empty-state">لا توجد بيانات مطابقة للبحث أو الفلتر الحالي.</div>
              ) : filteredStudentDirectory.map((student) => {
                const id = String(student['الرقم الجامعي'] ?? student.id ?? '').trim();
                const name = getStudentDisplayName(student);
                const className = String(student['الفئة'] ?? '').trim() || 'بدون فئة';
                const email = String(student['البريد الإلكتروني'] ?? '').trim();
                const phone = String(student['رقم الهاتف'] ?? '').trim();
                const avatarUrl = String(student.avatar_url ?? '').trim();
                const chatId = String(student.telegram_chat_id ?? student['telegram_chat_id'] ?? '').trim();
                const telegramEnabled = student.telegram_notifications_enabled === true
                  || ['true', '1', 'yes'].includes(String(student.telegram_notifications_enabled ?? student['telegram_notifications_enabled'] ?? '').toLowerCase());
                return (
                  <article className="student-management-card" key={`${id || name}-${className}`}>
                    <div className="student-management-card-header">
                      <div className="student-management-identity">
                        {avatarUrl ? (
                          <button
                            type="button"
                            className="student-management-avatar-button"
                            aria-label={`تكبير صورة ${name}`}
                            title="تكبير الصورة"
                            onClick={() => setStudentPhotoPreview({ url: avatarUrl, name })}
                          >
                            <img className="student-management-avatar" src={avatarUrl} alt={`صورة ${name}`} loading="lazy" />
                          </button>
                        ) : (
                          <span className="student-management-avatar-placeholder" aria-label="لا توجد صورة شخصية">
                            <UserRound size={32} aria-hidden="true" />
                          </span>
                        )}
                        <strong>{name}</strong>
                      </div>
                      <span className="student-management-badge">{className}</span>
                    </div>
                    <div className="student-management-card-body">
                      <span>الرقم: {id || 'غير محدد'}</span>
                      <span>القسم: {String(student['القسم'] ?? 'غير محدد')}</span>
                      <span>السنة: {String(student['السنه الدراسية'] ?? 'غير محدد')}</span>
                      <span>الهاتف: {String(student['رقم الهاتف'] ?? 'غير محدد')}</span>
                    </div>
                    <div className="student-management-card-actions">
                      <button
                        type="button"
                        className="action-button"
                        onClick={() => void openStudentFile(student)}
                        disabled={studentFileGradesLoading}
                      >
                        ملف الطالب والنتائج
                      </button>
                      {normalizeSupervisorDegree(supervisorDegree) === '1' && (
                        <button
                          type="button"
                          className="action-button warning"
                          onClick={() => openStudentWarning({
                            type: 'student',
                            studentId: id,
                            studentName: name,
                            className: String(student['الفئة'] ?? '').trim(),
                            year: String(student['السنه الدراسية'] ?? '').trim(),
                          })}
                        >
                          إضافة إنذار
                        </button>
                      )}
                      <button type="button" className="action-button primary" onClick={() => handleOpenStudentEditor(student)}>تعديل</button>
                      <button
                        type="button"
                        className="action-button danger"
                        onClick={() => void deleteStudentAccount(student)}
                        disabled={Boolean(deletingStudentId)}
                      >
                        {deletingStudentId === id ? 'جارٍ الحذف...' : 'حذف الحساب'}
                      </button>
                      {telegramEnabled && chatId ? (
                        <button type="button" className="action-button" style={{ background: 'var(--secondary-color)', color: '#fff' }} onClick={() => openStudentMessageComposer(student, 'telegram')}>إرسال تلجرام</button>
                      ) : email ? (
                        <button type="button" className="action-button" style={{ background: 'var(--secondary-color)', color: '#fff' }} onClick={() => openStudentMessageComposer(student, 'email')}>إرسال بريد إلكتروني</button>
                      ) : phone ? (
                        <a className="action-button student-call-button" href={`tel:${phone.replace(/[^+\d]/g, '')}`}>اتصال بالطالب</a>
                      ) : (
                        <span className="student-no-contact">لا توجد وسيلة تواصل</span>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>

            {studentWarningTarget && (
              <div
                className="student-message-modal-backdrop"
                role="presentation"
                onClick={(event) => {
                  if (event.target === event.currentTarget) closeStudentWarning();
                }}
              >
                <section
                  className="student-message-modal"
                  role="dialog"
                  aria-modal="true"
                  aria-labelledby="student-warning-title"
                >
                  <div className="student-message-modal-header">
                    <div>
                      <span className="feature-panel-kicker">إدارة الطلاب</span>
                      <h2 id="student-warning-title">
                        {studentWarningTarget.type === 'student' ? 'إضافة إنذار لطالب' : 'إضافة إنذار لفئة'}
                      </h2>
                    </div>
                    <button
                      type="button"
                      className="student-message-close"
                      aria-label="إغلاق"
                      disabled={studentWarningSaving}
                      onClick={closeStudentWarning}
                    >×</button>
                  </div>
                  {studentWarningTarget.type === 'student' ? (
                    <p className="student-message-meta">
                      الطالب: {studentWarningTarget.studentName} · الرقم الجامعي: {studentWarningTarget.studentId}
                    </p>
                  ) : (
                    <div className="student-warning-class-fields">
                      <label>
                        السنة الدراسية
                        <select
                          value={studentWarningTarget.year}
                          onChange={(event) => setStudentWarningTarget((current) => current
                            ? { ...current, year: event.target.value, className: '' }
                            : current)}
                        >
                          {allowedStudentYears.map((year) => <option key={year} value={year}>{year}</option>)}
                        </select>
                      </label>
                      <label>
                        الفئة
                        <select
                          value={studentWarningTarget.className}
                          onChange={(event) => setStudentWarningTarget((current) => current
                            ? { ...current, className: event.target.value }
                            : current)}
                          required
                        >
                          <option value="">اختر الفئة</option>
                          {getClassOptionsForYear(academicClasses, academicManagementLoaded, studentWarningTarget.year)
                            .filter((className) => className !== 'بدون فئة')
                            .map((className) => <option key={className} value={className}>{className}</option>)}
                        </select>
                      </label>
                    </div>
                  )}
                  <form className="student-warning-form" onSubmit={(event) => void submitStudentWarning(event)}>
                    <label>
                      سبب الإنذار
                      <input
                        value={studentWarningReason}
                        onChange={(event) => setStudentWarningReason(event.target.value)}
                        maxLength={300}
                        required
                        placeholder="اكتب سبب الإنذار"
                      />
                    </label>
                    <label>
                      التفاصيل (اختياري)
                      <textarea
                        value={studentWarningDetails}
                        onChange={(event) => setStudentWarningDetails(event.target.value)}
                        maxLength={1500}
                        rows={4}
                        placeholder="تفاصيل إضافية للطالب"
                      />
                    </label>
                    <div className="student-form-actions">
                      <button type="submit" className="action-button warning" disabled={studentWarningSaving}>
                        {studentWarningSaving ? 'جارٍ حفظ الإنذار...' : 'حفظ الإنذار'}
                      </button>
                      <button type="button" className="action-button" disabled={studentWarningSaving} onClick={closeStudentWarning}>
                        إلغاء
                      </button>
                    </div>
                  </form>
                </section>
              </div>
            )}

            <div className="student-directory-pagination" style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 12, margin: '18px 0' }}>
              <button
                type="button"
                className="action-button"
                disabled={studentDirectoryLoading || studentDirectoryPage === 0}
                onClick={() => setStudentDirectoryPage((page) => Math.max(0, page - 1))}
              >السابق</button>
              <span>صفحة {studentDirectoryPage + 1}</span>
              <button
                type="button"
                className="action-button"
                disabled={studentDirectoryLoading || !studentDirectoryHasMore}
                onClick={() => setStudentDirectoryPage((page) => page + 1)}
              >التالي</button>
            </div>

            {editingStudentId && (
              <form className="student-form-grid student-edit-form" onSubmit={(event) => {
                event.preventDefault();
                void saveEditedStudent();
              }}>
                <input value={editingStudentDraft['اسم الطالب'] ?? ''} onChange={(event) => setEditingStudentDraft({ ...editingStudentDraft, 'اسم الطالب': event.target.value })} placeholder="اسم الطالب" required />
                <input value={editingStudentDraft['اسم الاب'] ?? ''} onChange={(event) => setEditingStudentDraft({ ...editingStudentDraft, 'اسم الاب': event.target.value })} placeholder="اسم الأب" required />
                <input value={editingStudentDraft['الكنية'] ?? ''} onChange={(event) => setEditingStudentDraft({ ...editingStudentDraft, 'الكنية': event.target.value })} placeholder="الكنية" required />
                <input value={editingStudentDraft['الرقم الجامعي'] ?? ''} onChange={(event) => setEditingStudentDraft({ ...editingStudentDraft, 'الرقم الجامعي': event.target.value })} placeholder="الرقم الجامعي" required />
                <div className="student-password-field">
                  <input
                    aria-label="كلمة مرور جديدة للطالب"
                    value={editingStudentDraft['كلمة السر'] ?? ''}
                    onChange={(event) => setEditingStudentDraft({ ...editingStudentDraft, 'كلمة السر': event.target.value })}
                    placeholder="كلمة مرور جديدة (اتركها فارغة دون تغيير)"
                    type={showEditingStudentPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    minLength={6}
                  />
                  <button type="button" className="action-button" onClick={() => setShowEditingStudentPassword((visible) => !visible)} aria-label={showEditingStudentPassword ? 'إخفاء كلمة المرور الجديدة' : 'إظهار كلمة المرور الجديدة'}>
                    {showEditingStudentPassword ? <EyeOff size={17} aria-hidden="true" /> : <Eye size={17} aria-hidden="true" />}
                    <span>{showEditingStudentPassword ? 'إخفاء' : 'إظهار'}</span>
                  </button>
                </div>
                <input value={editingStudentDraft['القسم'] ?? defaultStudentSection} onChange={(event) => setEditingStudentDraft({ ...editingStudentDraft, 'القسم': event.target.value })} placeholder="القسم" readOnly />
                <select value={editingStudentDraft['الفئة'] ?? ''} onChange={(event) => setEditingStudentDraft({ ...editingStudentDraft, 'الفئة': event.target.value })}>
                  <option value="">بدون فئة</option>
                  {getClassOptionsForYear(academicClasses, academicManagementLoaded, editingStudentDraft['السنه الدراسية'] ?? '').map((className) => <option key={className} value={className}>{className}</option>)}
                </select>
                <select value={editingStudentDraft['السنه الدراسية'] ?? ''} onChange={(event) => setEditingStudentDraft({ ...editingStudentDraft, 'السنه الدراسية': event.target.value })} required>
                  <option value="">اختر السنة</option>
                  {allowedStudentYears.map((year) => <option key={year} value={year}>{year}</option>)}
                </select>
                <input value={editingStudentDraft['رقم الهاتف'] ?? ''} onChange={(event) => setEditingStudentDraft({ ...editingStudentDraft, 'رقم الهاتف': event.target.value })} placeholder="رقم الهاتف" required />
                <input value={editingStudentDraft['البريد الإلكتروني'] ?? ''} onChange={(event) => setEditingStudentDraft({ ...editingStudentDraft, 'البريد الإلكتروني': event.target.value })} placeholder="البريد الإلكتروني" type="email" required />
                <input value={editingStudentDraft['نوع التسجيل'] ?? ''} onChange={(event) => setEditingStudentDraft({ ...editingStudentDraft, 'نوع التسجيل': event.target.value })} placeholder="نوع التسجيل" />
                <textarea value={editingStudentDraft['ملاحظة'] ?? ''} onChange={(event) => setEditingStudentDraft({ ...editingStudentDraft, 'ملاحظة': event.target.value })} placeholder="ملاحظة" rows={3} />
                <div className="student-form-actions">
                  <button type="submit" className="action-button primary">حفظ التعديل</button>
                  <button type="button" className="action-button warning" onClick={() => { setEditingStudentId(''); setEditingStudentDraft({}); }}>إلغاء</button>
                </div>
              </form>
            )}

            {selectedStudentFile && (
              <div
                className="student-message-modal-backdrop"
                role="presentation"
                onClick={(event) => {
                  if (event.target === event.currentTarget) setSelectedStudentFile(null);
                }}
              >
                <section
                  className="student-message-modal student-file-modal"
                  role="dialog"
                  aria-modal="true"
                  aria-labelledby="student-file-title"
                >
                  <div className="student-message-modal-header">
                    <div>
                      <span className="feature-panel-kicker">ملف الطالب</span>
                      <h2 id="student-file-title">{getStudentDisplayName(selectedStudentFile)}</h2>
                    </div>
                    <button
                      type="button"
                      className="student-message-close"
                      aria-label="إغلاق ملف الطالب"
                      onClick={() => setSelectedStudentFile(null)}
                    >×</button>
                  </div>
                  <p className="student-message-meta">
                    الرقم الجامعي: {getStudentIdentifier(selectedStudentFile) || 'غير محدد'}
                    {' · '}السنة: {String(selectedStudentFile['السنه الدراسية'] ?? 'غير محددة')}
                    {' · '}الفئة: {String(selectedStudentFile['الفئة'] ?? '').trim() || 'بدون فئة'}
                  </p>
                  <h3>النتائج المنشورة على البوابة</h3>
                  {studentFileGradesLoading ? (
                    <p role="status">جارٍ تحميل النتائج...</p>
                  ) : studentFileGradesError ? (
                    <p role="alert" className="form-error">{studentFileGradesError}</p>
                  ) : !studentFileGrades?.length ? (
                    <p>لم تُدخل نتائج لهذا الطالب حتى الآن.</p>
                  ) : (
                    <div className="student-file-grades-list">
                      {studentFileGradesBySubject.map(({ subject, grades }) => (
                        <section className="student-file-subject-group" key={subject}>
                          <h4>{subject}</h4>
                          <div className="student-file-subject-components">
                            {grades.map((grade, index) => (
                              <article className="student-file-grade-row" key={`${grade.component}-${index}`}>
                                <strong>{grade.component}</strong>
                                <span>العلامة: <b>{grade.score}</b> / {grade.maxScore}</span>
                                <span>المدرس: {grade.teacher}</span>
                                <small>{grade.updatedAt ? new Date(grade.updatedAt).toLocaleString('ar') : 'وقت الإدخال غير متوفر'}</small>
                              </article>
                            ))}
                          </div>
                        </section>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            )}

            {studentPhotoPreview && (
              <div
                className="student-photo-modal-backdrop"
                role="presentation"
                onClick={(event) => {
                  if (event.target === event.currentTarget) setStudentPhotoPreview(null);
                }}
              >
                <section
                  className="student-photo-modal"
                  role="dialog"
                  aria-modal="true"
                  aria-label={`صورة الطالب ${studentPhotoPreview.name}`}
                >
                  <button
                    type="button"
                    className="student-message-close"
                    aria-label="إغلاق الصورة"
                    onClick={() => setStudentPhotoPreview(null)}
                  >×</button>
                  <img src={studentPhotoPreview.url} alt={`صورة الطالب ${studentPhotoPreview.name}`} />
                </section>
              </div>
            )}
          </section>
        )}

        {supervisorLoggedIn && selectedFeature === 'supervisors' && (
          <section className="admin-dashboard-panel">
            <div className="admin-dashboard-heading">
              <div>
                <span className="feature-panel-kicker">إدارة الحسابات</span>
                <h1>إدارة المشرفين</h1>
                <p>إضافة الحسابات وتعديل صلاحياتها وتحديث بيانات الدخول من مكان واحد.</p>
              </div>
              <button type="button" className="action-button primary" onClick={() => void refreshAdminData()}>
                تحديث القائمة
              </button>
            </div>
            <form className="admin-supervisor-form" onSubmit={handleSupervisorFormSubmit}>
              <input value={supervisorForm.username} onChange={(event) => setSupervisorForm({ ...supervisorForm, username: event.target.value })} placeholder="اسم المستخدم" required />
              <input value={supervisorForm.password} onChange={(event) => setSupervisorForm({ ...supervisorForm, password: event.target.value })} placeholder={editingSupervisorId ? 'كلمة مرور جديدة (اختياري)' : 'كلمة المرور'} type="password" required={!editingSupervisorId} />
              <select value={supervisorForm.degree} onChange={(event) => setSupervisorForm({ ...supervisorForm, degree: event.target.value })}><option value="1">الدرجة 1</option><option value="2">الدرجة 2</option><option value="3">الدرجة 3</option><option value="4">الدرجة 4 - قسم الدعم</option><option value="exam">موظف الامتحانات</option></select>
              <button type="submit" className="action-button primary">{editingSupervisorId ? 'حفظ التعديل' : 'إضافة مشرف'}</button>
              {editingSupervisorId && <button type="button" className="action-button warning" onClick={() => { setEditingSupervisorId(''); setSupervisorForm({ username: '', password: '', degree: '3' }); }}>إلغاء</button>}
            </form>
            <div className="admin-record-list">
              {supervisorRecords.map((row, index) => { const credentials = getSupervisorCredentials(row); const id = getSupervisorRecordId(row); const username = String(credentials.username || 'مشرف'); const degree = String(getSupervisorDegree(row) || 'غير محدد'); return <div className="admin-supervisor-item" key={`${id || username}-${index}`}><strong>{username}</strong><span>الدرجة {degree}</span><button type="button" onClick={() => { setEditingSupervisorId(id); setSupervisorForm({ username, password: '', degree: degree === 'غير محدد' ? '3' : degree }); }}>تعديل</button><button type="button" onClick={() => void handleSupervisorDelete(row)}>حذف</button></div>; })}
            </div>
          </section>
        )}

        {supervisorLoggedIn && selectedFeature === 'logs' && (
          <section className="admin-dashboard-panel audit-log-panel">
            <div className="admin-dashboard-heading">
              <div>
                <span className="feature-panel-kicker">المتابعة والتدقيق</span>
                <h1>سجلات النظام</h1>
                <p>سجلات الطلاب والمدرسين والمشرفين مع بيانات العملية والجهاز وعنوان الشبكة.</p>
              </div>
              <button type="button" className="action-button primary" onClick={() => void refreshAuditLogs()} disabled={adminLoading}>تحديث السجلات</button>
            </div>
            <div className="audit-log-filters">
              <label>
                <span>عرض سجل طالب كامل بالرقم الجامعي</span>
                <input
                  inputMode="numeric"
                  dir="ltr"
                  value={auditLogStudentId}
                  onChange={(event) => setAuditLogStudentId(event.target.value)}
                  placeholder="الرقم الجامعي"
                />
              </label>
              <button
                type="button"
                className="action-button primary"
                onClick={() => void refreshAuditLogs(auditLogStudentId)}
                disabled={adminLoading || !auditLogStudentId.trim()}
              >
                عرض سجل الطالب
              </button>
              <label>
                <span>بحث بالاسم أو الرقم أو عنوان IP</span>
                <input value={auditLogSearch} onChange={(event) => setAuditLogSearch(event.target.value)} placeholder="ابحث في المستخدمين والعمليات..." />
              </label>
              <label>
                <span>نوع المستخدم</span>
                <select value={auditLogUserType} onChange={(event) => setAuditLogUserType(event.target.value)}>
                  <option value="all">كل المستخدمين</option>
                  <option value="student">الطلاب</option>
                  <option value="teacher">المدرسون</option>
                  <option value="supervisor">المشرفون</option>
                  <option value="support_supervisor">قسم الدعم - الدرجة الرابعة</option>
                </select>
              </label>
              <label>
                <span>نوع العملية</span>
                <select value={auditLogActionType} onChange={(event) => setAuditLogActionType(event.target.value)}>
                  <option value="all">كل العمليات</option>
                  <option value="authentication">دخول وخروج</option>
                  <option value="password">تغيير كلمة المرور</option>
                  <option value="class">تغيير الفئة</option>
                  <option value="attendance">الحضور والإنذارات</option>
                  <option value="management">إدارة المدرسين والمواد والفئات</option>
                  <option value="accounts">إدارة حسابات الطلاب</option>
                  <option value="grades">إدخال العلامات وحذفها</option>
                  <option value="other">عمليات أخرى</option>
                </select>
              </label>
              <strong className="audit-log-result-count">النتائج المحمّلة: {filteredAuditLogs.length}</strong>
            </div>
            <div className="audit-log-table-wrap">
              <table className="audit-log-table">
                <thead>
                  <tr>
                    <th>التاريخ والوقت</th>
                    <th>المستخدم</th>
                    <th>النوع</th>
                    <th>العملية</th>
                    <th>التفاصيل</th>
                    <th>عنوان IP</th>
                    <th>الجهاز والمتصفح</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredAuditLogs.map((log, index) => {
                    const action = String(getAdminRecordValue(log, ['action']) || 'عملية');
                    const userType = String(getAdminRecordValue(log, ['user_type']) || '');
                    const details = getAdminRecordValue(log, ['details']);
                    const detailText = typeof details === 'string' ? details : JSON.stringify(details ?? {}, null, 2);
                    const deviceType = String(getAdminRecordValue(log, ['device_type']) || '');
                    const platform = String(getAdminRecordValue(log, ['platform']) || '');
                    const userAgent = String(getAdminRecordValue(log, ['user_agent']) || '');
                    const createdAt = String(getAdminRecordValue(log, ['created_at']) || '');
                    const parsedCreatedAt = new Date(createdAt);
                    return (
                      <tr key={`${getAdminRecordValue(log, ['log_id'])}-${index}`}>
                        <td>{createdAt && !Number.isNaN(parsedCreatedAt.getTime())
                          ? parsedCreatedAt.toLocaleString('ar-SY', {
                            timeZone: 'Asia/Damascus',
                            year: 'numeric',
                            month: '2-digit',
                            day: '2-digit',
                            hour: '2-digit',
                            minute: '2-digit',
                            second: '2-digit',
                            hour12: false,
                          })
                          : createdAt || '—'}</td>
                        <td>
                          <strong>{String(getAdminRecordValue(log, ['full_name']) || getAdminRecordValue(log, ['username']) || 'غير محدد')}</strong>
                          <small>{String(getAdminRecordValue(log, ['username']) || '')}{getAdminRecordValue(log, ['user_id']) ? ` · ${String(getAdminRecordValue(log, ['user_id']))}` : ''}</small>
                        </td>
                        <td><span className={`audit-log-user-type ${userType}`}>{auditUserTypeLabels[userType] || userType || 'غير محدد'}</span></td>
                        <td>{getAuditActionLabel(action)}</td>
                        <td>
                          <details className="audit-log-details">
                            <summary>عرض التفاصيل</summary>
                            <pre>{detailText}</pre>
                            <small>المسار: {String(getAdminRecordValue(log, ['path']) || '—')}</small>
                          </details>
                        </td>
                        <td dir="ltr">{String(getAdminRecordValue(log, ['ip_address']) || 'غير متوفر')}</td>
                        <td>
                          <strong>{deviceType === 'mobile' ? 'جوال' : deviceType === 'desktop' ? 'كمبيوتر' : deviceType || 'غير معروف'}</strong>
                          <small>{platform || 'منصة غير محددة'}</small>
                          <small>{userAgent}</small>
                        </td>
                      </tr>
                    );
                  })}
                  {!filteredAuditLogs.length && (
                    <tr><td colSpan={7} className="audit-log-empty">لا توجد سجلات مطابقة. تأكد من تشغيل ملف supabase-audit-log.sql.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
            {auditLogNextOffset !== null && (
              <button
                type="button"
                className="action-button primary"
                onClick={() => void loadMoreAuditLogs()}
                disabled={auditLogsLoadingMore || adminLoading}
              >
                {auditLogsLoadingMore ? 'جارٍ تحميل السجلات...' : 'تحميل سجلات أقدم'}
              </button>
            )}
          </section>
        )}

        {supervisorLoggedIn && selectedFeature === 'attendance' && supervisorDegree === '4'
          && supervisorAccountType !== 'support_student' && !attendanceWindowOpen && (
          <section className="panel" role="status">
            <div className="panel-header"><span>تسجيل الحضور مغلق حالياً</span></div>
            <p>هذه الوظيفة لمشرفي الدرجة الرابعة متاحة من الأحد إلى الخميس، بين الساعة 08:00 والساعة 14:00 بتوقيت دمشق. لا يمكن تسجيل أو حفظ الحضور خارج هذه الساعات.</p>
          </section>
        )}

        {supervisorLoggedIn && selectedFeature === 'attendance'
          && (supervisorDegree !== '4' || attendanceWindowOpen || supervisorAccountType === 'support_student') && (
          <>
            <header className="attendance-header">
          <div className="attendance-header-inner">
            <img
              src="/institute-logo.png"
              alt="شعار المعهد"
              className="attendance-logo"
            />
            <div>
              <h1>المعهد التقاني لطب الأسنان</h1>
              <p>جامعة اللاذقية - نظام الحضور والغياب الإلكتروني</p>
            </div>
          </div>
        </header>

        <div className="attendance-title">نظام الحضور والغياب الإلكتروني</div>

        {supervisorLoggedIn && selectedFeature === 'attendance' && !sessionActive && (
          <section className="panel">
            <div className="panel-header">
              <span>إعدادات الجلسة</span>
            </div>

            {canRecordHistoricalAttendance && (
              <section className="session-info" style={{ marginBottom: 18 }}>
                <button
                  type="button"
                  className={historicalAttendanceMode ? 'action-button warning' : 'action-button'}
                  onClick={() => setHistoricalAttendanceMode((current) => !current)}
                  aria-pressed={historicalAttendanceMode}
                >
                  {historicalAttendanceMode ? 'العودة لتسجيل حضور اليوم' : 'تسجيل حضور سابق (ترحيل ورقي)'}
                </button>
                {historicalAttendanceMode && (
                  <div style={{ marginTop: 12 }}>
                    <label className="field-group" htmlFor="attendance-date">
                      تاريخ الحضور الورقي
                      <input
                        id="attendance-date"
                        type="date"
                        value={selectedAttendanceDate}
                        max={getLocalDate()}
                        onChange={(event) => setSelectedAttendanceDate(event.target.value)}
                        required
                      />
                    </label>
                    <p style={{ margin: '8px 0 0' }}>
                      ستُسجل الحضور والغياب على التاريخ المحدد، مع حفظ وقت الترحيل واسم المشرف في سجل الجلسة.
                    </p>
                  </div>
                )}
              </section>
            )}

            <div className="field-group">
              <label htmlFor="year-select">السنة الدراسية</label>
              <select id="year-select" value={selectedYear} onChange={(e) => {
                const nextYear = e.target.value;
                setSelectedYear(nextYear);
                if (academicManagementLoaded) {
                  const nextCourse = academicSubjects.find((item) => item.student_year === nextYear)?.name ?? '';
                  const nextClass = getClassOptionsForYear(academicClasses, true, nextYear)[0] ?? '';
                  setSelectedCourse(nextCourse);
                  setSelectedClass(nextClass);
                }
              }}>
                {yearOptions.map((year) => (
                  <option value={year} key={year}>سنة {year}</option>
                ))}
              </select>
            </div>

            <div className="field-group">
              <label htmlFor="course-select">اختر المادة</label>
              <select
                id="course-select"
                value={selectedCourse}
                onChange={(e) => setSelectedCourse(e.target.value)}
                disabled={!academicManagementLoaded || academicManagementLoading
                  || !academicSubjects.some((item) => item.student_year === selectedYear)}
              >
                <option value="">
                  {!academicManagementLoaded
                    ? academicManagementLoading ? 'جارٍ تحميل المواد...' : 'تعذر تحميل المواد؛ حدّث القائمة'
                    : academicSubjects.some((item) => item.student_year === selectedYear)
                      ? '-- اختر المادة --'
                      : 'لا توجد مواد مسجلة لهذه السنة'}
                </option>
                {academicSubjects.filter((item) => item.student_year === selectedYear).map((subject) => (
                  <option value={subject.name} key={subject.id}>{subject.name}</option>
                ))}
              </select>
              {academicManagementNotice && academicManagementNoticeType === 'error'
                && <p className="teacher-account-notice error" role="alert">{academicManagementNotice}</p>}
              {!academicManagementLoaded && !academicManagementLoading && (
                <button type="button" className="action-button" onClick={() => void refreshAcademicManagement()}>
                  إعادة تحميل المواد والفئات
                </button>
              )}
            </div>

            <div className="field-group">
              <label htmlFor="class-select">اختر الفئة</label>
              <select id="class-select" value={selectedClass} onChange={(e) => setSelectedClass(e.target.value)}>
                <option value="">-- اختر الفئة --</option>
                {getClassOptionsForYear(academicClasses, academicManagementLoaded, selectedYear).map((className) => (
                  <option value={className} key={className}>فئة {className}</option>
                ))}
              </select>
            </div>

            <button className="action-button primary" type="button" onClick={startSession}
              disabled={loading || academicManagementLoading || !academicManagementLoaded || !selectedCourse}>
              {loading ? 'جاري تحميل البيانات...' : historicalAttendanceMode ? 'بدء ترحيل الحضور السابق' : 'بدء جلسة الحضور'}
            </button>

            <div className="session-info" style={{ marginTop: 20 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                <strong>سجل جلسات الحضور والغياب</strong>
                {supervisorDegree === '1' && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <select
                      aria-label="نطاق تنزيل جلسات الحضور"
                      value={attendanceExportScope}
                      onChange={(event) => setAttendanceExportScope(event.target.value as 'all' | 'course' | 'date' | 'session')}
                    >
                      <option value="all">كل الجلسات المحفوظة</option>
                      <option value="course">جلسات مادة محددة</option>
                      <option value="date">جلسات تاريخ محدد</option>
                      <option value="session">جلسة محددة</option>
                    </select>
                    {attendanceExportScope === 'course' && (
                      <select
                        aria-label="المادة المراد تصدير جلساتها"
                        value={attendanceExportCourse}
                        onChange={(event) => setAttendanceExportCourse(event.target.value)}
                      >
                        <option value="">-- اختر المادة --</option>
                        {exportableAttendanceCourses.map((course) => <option value={course} key={course}>{course}</option>)}
                      </select>
                    )}
                    {attendanceExportScope === 'date' && (
                      <select
                        aria-label="تاريخ جلسات الحضور المراد تصديرها"
                        value={attendanceExportDate}
                        onChange={(event) => setAttendanceExportDate(event.target.value)}
                      >
                        <option value="">-- اختر التاريخ --</option>
                        {exportableAttendanceDates.map((date) => <option value={date} key={date}>{date}</option>)}
                      </select>
                    )}
                    {attendanceExportScope === 'session' && (
                      <select
                        aria-label="جلسة الحضور المراد تصديرها"
                        value={attendanceExportSessionId}
                        onChange={(event) => setAttendanceExportSessionId(event.target.value)}
                      >
                        <option value="">-- اختر الجلسة --</option>
                        {exportableAttendanceSessionsForDate.map((session) => (
                          <option value={session.id} key={session.id}>
                            {session.course} - الفئة {session.classValue} - {session.sessionDate}
                          </option>
                        ))}
                      </select>
                    )}
                    <button
                      type="button"
                      className="action-button"
                      onClick={() => void downloadAttendanceSessionsExcel()}
                      disabled={attendanceExporting || !exportableAttendanceSessions.length
                        || (attendanceExportScope === 'course' && !attendanceExportCourse)
                        || (attendanceExportScope === 'date' && !attendanceExportDate)
                        || (attendanceExportScope === 'session' && !attendanceExportSessionId)}
                    >
                      {attendanceExporting ? 'جاري تجهيز Excel...' : 'تنزيل Excel'}
                    </button>
                    <small>يشمل التصدير الجلسات المحفوظة فقط.</small>
                  </div>
                )}
              </div>
              {recentSessions.length === 0 ? (
                <div style={{ marginTop: 8 }}>لا توجد جلسات مسجلة.</div>
              ) : (
                <div style={{ marginTop: 8 }}>
                  {recentSessions.map((session) => (
                    <div key={session.id} style={{ marginTop: 6, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                      <span>
                        {session.isPaperImport ? 'ترحيل ورقي - ' : ''}{session.course} - الفئة {session.classValue} - {session.sessionDate} - {session.supervisor} - {new Date(session.startedAt).toLocaleTimeString('ar-EG')} - {session.status}
                      </span>
                      {session.status !== 'محفوظة'
                        && normalizeSupervisorValue(session.supervisor) === normalizeSupervisorValue(supervisorUsername)
                        && (
                          <Link className="action-button" href={`/attendance/${encodeURIComponent(session.id)}`}>
                            رابط استئناف الجلسة
                          </Link>
                        )}
                      {supervisorDegree === '1' && (
                        <button
                          className="action-button"
                          type="button"
                          onClick={() => void openSessionDetails(session)}
                          disabled={sessionDetailsLoading}
                        >
                          تفاصيل الجلسة
                        </button>
                      )}
                      {supervisorDegree === '1' && (
                        <button
                          className="action-button danger"
                          type="button"
                          onClick={() => void deleteAttendanceSession(session)}
                          disabled={loading}
                        >
                          حذف الجلسة كاملة
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
            {selectedSessionDetails && (
              <div className="attendance-qr-scanner-backdrop" onClick={() => setSelectedSessionDetails(null)}>
                <section className="attendance-qr-scanner-dialog" role="dialog" aria-modal="true" aria-label="تفاصيل جلسة الحضور" onClick={(event) => event.stopPropagation()}>
                  <div className="attendance-qr-scanner-heading">
                    <div>
                      <h2>تفاصيل جلسة الحضور</h2>
                      <p>{selectedSessionDetails.session.isPaperImport ? 'ترحيل ورقي - ' : ''}{selectedSessionDetails.session.course} - الفئة {selectedSessionDetails.session.classValue} - التاريخ {selectedSessionDetails.session.sessionDate} - المشرف {selectedSessionDetails.session.supervisor}</p>
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button type="button" className="action-button primary" onClick={printSelectedAttendanceSession}>طباعة الجلسة</button>
                      <button type="button" className="attendance-qr-scanner-close" onClick={() => setSelectedSessionDetails(null)}>إغلاق</button>
                    </div>
                  </div>
                  {selectedSessionDetails.records.length ? (
                    <div style={{ display: 'grid', gap: 8, maxHeight: '55vh', overflow: 'auto' }}>
                      {selectedSessionDetails.records.map((record) => (
                        <article key={record.studentId} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, borderBottom: '1px solid #e2e8f0', padding: '8px 4px', flexWrap: 'wrap' }}>
                          <strong>{record.studentName || record.studentId}</strong>
                          <span>{record.studentId}</span>
                          <b className={['حاضر', 'present'].includes(record.status) ? 'teacher-record-status present' : 'teacher-record-status absent'}>{record.status}</b>
                          {record.time && <span>{record.time}</span>}
                          {record.absenceReason && <small>السبب: {record.absenceReason}</small>}
                        </article>
                      ))}
                    </div>
                  ) : <p>لا توجد سجلات حضور مرتبطة بهذه الجلسة.</p>}
                </section>
              </div>
            )}
          </section>
        )}

        {supervisorLoggedIn && loading && <div className="loading-box">جاري تحميل البيانات...</div>}

        {supervisorLoggedIn && sessionActive && (supervisorDegree !== '4' || attendanceWindowOpen
          || (supervisorAccountType === 'support_student' && isHistoricalSession)) && (
          <section className="panel">
            <div className="panel-header attendance-scanner-header">
              <span>جلسة الحضور النشطة</span>
              {!isHistoricalSession && (
                <button
                  type="button"
                  className="action-button primary attendance-qr-scan-button"
                  onClick={() => { scannedQrStudentIdsRef.current.clear(); setQrScannerError(''); setShowQrScanner(true); }}
                >
                  <ScanLine size={17} aria-hidden="true" />
                  <span>مسح الباركود / QR</span>
                </button>
              )}
              {!isHistoricalSession && (
                <button
                  type="button"
                  className="action-button attendance-telegram-all-button"
                  onClick={() => void handleSendTelegramToAll()}
                  disabled={isSendingTelegramToAll || !students.some((student) => {
                    const enabled = student.telegram_notifications_enabled ?? student['telegram_notifications_enabled'] ?? false;
                    const isEnabled = typeof enabled === 'string'
                      ? ['true', '1', 'yes'].includes(enabled.trim().toLowerCase())
                      : Boolean(enabled);
                    return isEnabled && Boolean(String(student.telegram_chat_id ?? student['telegram_chat_id'] ?? '').trim());
                  })}
                >
                  {isSendingTelegramToAll ? 'جارٍ الإرسال للكل...' : 'إرسال تلجرام للكل'}
                </button>
              )}
            </div>

            <div className="session-info">
              {isHistoricalSession ? 'ترحيل حضور ورقي بتاريخ' : 'جلسة الحضور النشطة'}
              {isHistoricalSession && <> <strong>{activeSession?.sessionDate}</strong> - </>}
              <strong>{currentCourseText}</strong> - الفئة <strong>{currentClassText}</strong>
              {activeSession && (
                <div style={{ marginTop: 6 }}>
                  رابط استئناف الجلسة: <Link href={`/attendance/${encodeURIComponent(activeSession.id)}`}>/attendance/{activeSession.id}</Link>
                </div>
              )}
            </div>

            <div className="stats-grid">
              <div className="stat-box">
                <div className="stat-value">{stats.total}</div>
                <div className="stat-label">إجمالي الطلاب</div>
              </div>
              <div className="stat-box">
                <div className="stat-value">{stats.present}</div>
                <div className="stat-label">الحاضرين</div>
              </div>
              <div className="stat-box">
                <div className="stat-value">{stats.absent}</div>
                <div className="stat-label">الغائبين</div>
              </div>
              <div className="stat-box">
                <div className="stat-value">{stats.pending}</div>
                <div className="stat-label">بانتظار التسجيل</div>
              </div>
            </div>

            {!isHistoricalSession && <div className="student-actions" style={{ marginBottom: 18, gap: 12, alignItems: 'center', justifyContent: 'flex-start', flexWrap: 'wrap' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span>نطاق الموجة</span>
                <select
                  aria-label="تردد الموجة الصوتية"
                  value={attendanceToneFrequency}
                  onChange={(event) => {
                    const nextFrequency = Number(event.target.value);
                    setAttendanceToneFrequency(nextFrequency);
                    if (audioChallengeBusy) {
                      attendanceToneCleanupRef.current?.();
                      window.setTimeout(() => void triggerAttendanceUltrasonicTone(nextFrequency), 0);
                    }
                  }}
                >
                  <optgroup label="نغمات مسموعة - مدى أوضح غالبًا">
                    <option value={1000}>1000 هرتز</option>
                    <option value={1500}>1500 هرتز</option>
                    <option value={2000}>2000 هرتز</option>
                  </optgroup>
                  <optgroup label="نغمات عالية">
                    <option value={17000}>17 كيلوهرتز</option>
                    <option value={18000}>18 كيلوهرتز</option>
                    <option value={19000}>19 كيلوهرتز</option>
                    <option value={20000}>20 كيلوهرتز</option>
                  </optgroup>
                </select>
              </label>
              {!audioChallengeBusy ? (
                <button type="button" className="action-button primary" onClick={() => void triggerAttendanceUltrasonicTone()}>
                  بدء تكرار النبضات
                </button>
              ) : (
                <button type="button" className="action-button warning" onClick={() => attendanceToneCleanupRef.current?.()}>
                  إيقاف النبضات
                </button>
              )}
              <button type="button" className="action-button" onClick={() => createAttendanceChallenge()}>
                QR بديل
              </button>
              {audioChallengeStatus && <span className="session-info" style={{ margin: 0 }}>{audioChallengeStatus}</span>}
            </div>}
            {!isHistoricalSession && <p style={{ marginTop: -8, marginBottom: 18, color: '#64748b', fontSize: 13 }}>
              النغمات المسموعة قد تصل أبعد بحسب مكبر الصوت والضوضاء، لكنها ستكون مسموعة للطلاب. أبقِ مستوى الصوت معتدلًا واستخدم QR عند الحاجة.
            </p>}

            {showAttendanceChallengeQr && attendanceChallengeQr && (
              <div className="attendance-qr-scanner-backdrop" onClick={() => setShowAttendanceChallengeQr(false)}>
                <section className="attendance-qr-scanner-dialog" role="dialog" aria-modal="true" aria-labelledby="attendance-attendance-challenge-title" onClick={(event) => event.stopPropagation()}>
                  <div className="attendance-qr-scanner-heading">
                    <div>
                      <h2 id="attendance-attendance-challenge-title">QR بديل للحضور</h2>
                      <p>صلاحية الرمز 90 ثانية. أعد إصداره إذا انتهت صلاحيته.</p>
                    </div>
                    <button type="button" className="attendance-qr-scanner-close" onClick={() => setShowAttendanceChallengeQr(false)} aria-label="إغلاق رمز QR البديل">
                      إغلاق
                    </button>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'center', padding: '12px 0 6px' }}>
                    {attendanceChallengeQrImage
                      ? <img src={attendanceChallengeQrImage} alt="رمز QR بديل للحضور" style={{ maxWidth: '260px', width: '100%', borderRadius: 12, background: 'white', padding: 8 }} />
                      : <span>جارٍ إنشاء رمز QR...</span>}
                  </div>
                </section>
              </div>
            )}

            {showQrScanner && (
              <div className="attendance-qr-scanner-backdrop">
                <section className="attendance-qr-scanner-dialog" role="dialog" aria-modal="true" aria-labelledby="attendance-qr-scanner-title">
                  <div className="attendance-qr-scanner-heading">
                    <div>
                      <h2 id="attendance-qr-scanner-title">مسح باركود الطالب</h2>
                      <p>وجّه كاميرا الجهاز نحو رمز QR الخاص بالطالب.</p>
                    </div>
                    <button
                      type="button"
                      className="attendance-qr-scanner-close"
                      onClick={() => setShowQrScanner(false)}
                      aria-label="إغلاق ماسح QR"
                    >
                      إغلاق
                    </button>
                  </div>
                  <div className={`attendance-qr-scan-success${qrScanSuccess ? ' is-visible' : ''}`} role="status" aria-live="polite">
                    <CheckCircle2 size={19} aria-hidden="true" />
                    <span>تم تسجيل حضور {scannedStudentName}</span>
                  </div>
                  <video ref={qrVideoRef} className={`attendance-qr-scanner-video${qrScanSuccess ? ' is-success' : ''}`} muted playsInline />
                  {qrScannerLoading && <p className="attendance-qr-scanner-status">جارٍ تشغيل الكاميرا...</p>}
                  {qrScannerError && (
                    <div className="attendance-qr-scanner-error" role="alert">
                      <span>{qrScannerError}</span>
                      <button type="button" className="action-button primary" onClick={() => { setQrScannerError(''); setShowQrScanner(false); window.setTimeout(() => setShowQrScanner(true), 0); }}>
                        إعادة المحاولة
                      </button>
                    </div>
                  )}
                </section>
              </div>
            )}

            <form
              className="attendance-student-search"
              onSubmit={(event) => event.preventDefault()}
              role="search"
            >
              <label htmlFor="attendance-student-search">بحث عن طالب بالاسم أو الرقم الجامعي</label>
              <div className="attendance-student-search-controls">
                <input
                  id="attendance-student-search"
                  type="search"
                  value={attendanceStudentSearch}
                  onChange={(event) => setAttendanceStudentSearch(event.target.value)}
                  placeholder="اكتب اسم الطالب أو رقمه"
                />
                <button type="submit" className="action-button primary">
                  <Search size={17} aria-hidden="true" />
                  <span>بحث</span>
                </button>
                {attendanceStudentSearch && (
                  <button type="button" className="action-button" onClick={() => setAttendanceStudentSearch('')}>
                    مسح البحث
                  </button>
                )}
              </div>
              {attendanceStudentSearch.trim() && (
                <span className="attendance-student-search-count">النتائج: {matchingAttendanceStudents.length}</span>
              )}
            </form>

            <div className="student-grid">
              {!matchingAttendanceStudents.length && (
                <p className="session-info" role="status">لا توجد نتائج مطابقة للاسم أو الرقم الجامعي.</p>
              )}
              {matchingAttendanceStudents.map((student) => {
                const studentId = getStudentIdentifier(student);
                const entry = attendanceData[studentId];
                const status = entry?.status ?? 'pending';

                return (
                  <div key={studentId || getFullStudentName(student)} className={`student-card ${status}`}>
                    <div className="student-card-top">
                      <div className="attendance-student-identity">
                        {String(student.avatar_url ?? '').trim() ? (
                          <button
                            type="button"
                            className="attendance-student-avatar-button"
                            onClick={() => setSelectedAttendancePhoto({
                              url: String(student.avatar_url).trim(),
                              name: getFullStudentName(student),
                            })}
                            aria-label={`تكبير صورة ${getFullStudentName(student)}`}
                          >
                            <img
                              className="attendance-student-avatar"
                              src={String(student.avatar_url).trim()}
                              alt={`صورة ${getFullStudentName(student)}`}
                              loading="lazy"
                              onError={(event) => {
                                event.currentTarget.style.display = 'none';
                              }}
                            />
                          </button>
                        ) : (
                          <span className="attendance-student-avatar-placeholder" role="img" aria-label="لا توجد صورة شخصية">
                            <UserRound size={22} aria-hidden="true" />
                          </span>
                        )}
                        <div className="student-name">{getFullStudentName(student)}</div>
                      </div>
                      <div className="student-id">{studentId || 'بدون رقم'}</div>
                    </div>

                    <div className="student-meta">السنة: {student['السنه الدراسية'] ?? 'غير محدد'}</div>

                    <div className="student-actions">
                      <button type="button" className="mini-btn success" onClick={() => updateStudentStatus(student, 'present')}>
                        حاضر
                      </button>
                      <button type="button" className="mini-btn danger" onClick={() => updateStudentStatus(student, 'absent', 'غياب غير مبرر')}>
                        غياب
                      </button>
                    </div>

                    <div className={`status-pill ${status}`}>
                      {status === 'present' ? 'حاضر' : status === 'absent' ? 'غائب' : 'بانتظار'}
                    </div>

                    {entry?.timestamp && <div className="timestamp">تم التسجيل: {entry.timestamp}</div>}
                  </div>
                );
              })}
            </div>

            {selectedAttendancePhoto && (
              <div className="attendance-photo-backdrop" onClick={() => setSelectedAttendancePhoto(null)}>
                <section
                  className="attendance-photo-dialog"
                  role="dialog"
                  aria-modal="true"
                  aria-label={`صورة ${selectedAttendancePhoto.name}`}
                  onClick={(event) => event.stopPropagation()}
                >
                  <button
                    type="button"
                    className="attendance-photo-close"
                    onClick={() => setSelectedAttendancePhoto(null)}
                    aria-label="إغلاق الصورة"
                  >
                    <X size={22} aria-hidden="true" />
                  </button>
                  <img src={selectedAttendancePhoto.url} alt={`صورة ${selectedAttendancePhoto.name}`} />
                  <p>{selectedAttendancePhoto.name}</p>
                </section>
              </div>
            )}

            <div className="session-actions">
              <button
                type="button"
                className="action-button warning"
                onClick={resetSession}
              >
                ترك الجلسة مؤقتاً
              </button>
              <button
                type="button"
                className="action-button primary"
                onClick={saveSession}
                disabled={loading || saveInProgressRef.current || students.some((student) => {
                  const studentId = getStudentIdentifier(student);
                  return attendanceData[studentId]?.status !== 'present' && attendanceData[studentId]?.status !== 'absent';
                })}
              >
                {loading
                  ? 'جاري الحفظ...'
                  : 'إنهاء الجلسة وحفظ البيانات'}
              </button>
            </div>
            <nav className="attendance-scroll-controls" aria-label="التنقل في الصفحة">
              <button
                type="button"
                aria-label="الصعود إلى أعلى الصفحة"
                title="أعلى الصفحة"
                onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
              >
                <ArrowUp size={20} aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label="النزول إلى أسفل الصفحة"
                title="أسفل الصفحة"
                onClick={() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' })}
              >
                <ArrowDown size={20} aria-hidden="true" />
              </button>
            </nav>
          </section>
        )}
          </>
        )}
      </div>
    </main>
  );
}
