'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, Plus, Printer, RefreshCw, Trash2, Users, FlaskConical, Armchair, ImageDown } from 'lucide-react';

type SubjectOption = { id: string; name: string; student_year: string };
type ClassOption = { id: string; name: string; student_year: string };
type Lab = { name: string; capacity: string; previousName?: string };
type Assignment = { studentId: string; studentName: string; groupName: string; labName: string };
type Distribution = {
  id: string;
  title: string;
  subject_name: string;
  student_year: string;
  group_name: string;
  exclude_without_group?: boolean;
  exam_date: string;
  exam_time: string;
  labs: Array<{ name: string; capacity: number }>;
  assignments: Assignment[];
  created_at: string;
};

type Props = { supervisorUsername: string; supervisorPassword: string };
type LabGroup = { labName: string; capacity: number; assignments: Assignment[] };
type PrintablePage = { labName: string; assignments: Assignment[] };
const customSubjectOption = '__custom_subject__';
const yearOptions = ['أولى', 'ثانية'];
const imageRowsPerPage = 24;
const instituteGold = '#80642b';
const instituteGoldLight = '#b69a59';

const today = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};
const cleanFileName = (value: string) => value.replace(/[\\/:*?"<>|]/g, '-').slice(0, 80) || 'distribution';
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[character] ?? character));
const hasAssignedGroup = (value: string) => {
  const group = value.trim().replace(/^فئة\s*/i, '').replace(/\s+/g, '').toLocaleLowerCase();
  return Boolean(group) && !['بدونفئة', 'غيرمحدد', 'غيرمحددة', '-', '—'].includes(group);
};
const getLabGroups = (distribution: Distribution): LabGroup[] => {
  const labNames = [
    ...distribution.labs.map((lab) => lab.name),
    ...new Set(distribution.assignments.map((assignment) => assignment.labName)),
  ];
  return [...new Set(labNames)].map((labName) => ({
    labName,
    capacity: distribution.labs.find((lab) => lab.name === labName)?.capacity ?? 0,
    assignments: distribution.assignments.filter((assignment) => assignment.labName === labName),
  })).filter((group) => group.assignments.length > 0);
};
const getPrintablePages = (distribution: Distribution): PrintablePage[] => getLabGroups(distribution).flatMap((group) => {
  const pages: PrintablePage[] = [];
  for (let offset = 0; offset < group.assignments.length; offset += imageRowsPerPage) {
    pages.push({
      labName: group.labName,
      assignments: group.assignments.slice(offset, offset + imageRowsPerPage),
    });
  }
  return pages;
});

export default function ExamDistributionManagement({ supervisorUsername, supervisorPassword }: Props) {
  const [subjects, setSubjects] = useState<SubjectOption[]>([]);
  const [classes, setClasses] = useState<ClassOption[]>([]);
  const [distributions, setDistributions] = useState<Distribution[]>([]);
  const [subjectId, setSubjectId] = useState('');
  const [customSubjectName, setCustomSubjectName] = useState('');
  const [customYear, setCustomYear] = useState('أولى');
  const [groupName, setGroupName] = useState('');
  const [title, setTitle] = useState('');
  const [examDate, setExamDate] = useState(today);
  const [examTime, setExamTime] = useState('');
  const [labs, setLabs] = useState<Lab[]>([{ name: '', capacity: '' }]);
  const [editingLabs, setEditingLabs] = useState<Lab[]>([]);
  const [editingDistributionId, setEditingDistributionId] = useState('');
  const [selectedDistributionId, setSelectedDistributionId] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [countLoading, setCountLoading] = useState(false);
  const [studentCount, setStudentCount] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [exportingImages, setExportingImages] = useState(false);
  const [savingLabEdits, setSavingLabEdits] = useState(false);
  const [excludeWithoutGroup, setExcludeWithoutGroup] = useState(false);
  const [removingStudentId, setRemovingStudentId] = useState('');
  const [notice, setNotice] = useState('');
  const [noticeType, setNoticeType] = useState<'success' | 'error'>('success');
  const labsInitialized = useRef(false);

  const isCustomSubject = subjectId === customSubjectOption;
  const selectedSubject = subjects.find((subject) => subject.id === subjectId);
  const selectedYear = isCustomSubject ? customYear : selectedSubject?.student_year ?? '';
  const selectedSubjectName = isCustomSubject ? customSubjectName.trim() : selectedSubject?.name ?? '';
  const availableClasses = useMemo(
    () => classes.filter((item) => item.student_year === selectedYear),
    [classes, selectedYear]
  );
  const totalLabCapacity = labs.reduce((total, lab) => total + (Number(lab.capacity) || 0), 0);
  const availableSeats = totalLabCapacity - studentCount;
  const hasCapacityShortfall = totalLabCapacity > 0 && availableSeats < 0;
  const selectedDistribution = distributions.find((item) => item.id === selectedDistributionId)
    ?? distributions[0]
    ?? null;
  const labSummaries = useMemo(() => selectedDistribution?.labs.map((lab) => ({
    ...lab,
    assigned: selectedDistribution.assignments.filter((item) => item.labName === lab.name).length,
  })) ?? [], [selectedDistribution]);
  const selectedLabGroups = useMemo(
    () => selectedDistribution ? getLabGroups(selectedDistribution) : [],
    [selectedDistribution]
  );
  const hasUngroupedAssignments = selectedDistribution?.assignments.some((item) => !hasAssignedGroup(item.groupName)) ?? false;

  const request = useCallback(async (payload: Record<string, unknown>) => {
    const response = await fetch('/api/supervisor/exam-distributions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      body: JSON.stringify({ ...payload, supervisorUsername, supervisorPassword }),
    });
    const result = await response.json() as {
      success?: boolean;
      error?: string;
      subjects?: SubjectOption[];
      classes?: ClassOption[];
      distributions?: Distribution[];
      distribution?: Distribution;
      studentCount?: number;
      studentYear?: string;
      excludeWithoutGroup?: boolean;
      removedCount?: number;
      reassignedCount?: number;
    };
    if (!response.ok || !result.success) {
      const messages: Record<string, string> = {
        'supervisor-credentials-invalid': 'انتهت صلاحية الدخول؛ سجّل دخولك مجددًا.',
        'first-degree-supervisor-required': 'هذه الوظيفة متاحة لمشرف الدرجة الأولى فقط.',
        'distribution-no-students': 'لا يوجد طلاب مطابقون للسنة والفئة المحددتين.',
        'lab-capacity-insufficient': 'مجموع سعات المخابر أقل من عدد الطلاب.',
        'invalid-labs': 'تحقق من أسماء المخابر وسعاتها، ويجب ألا تتكرر الأسماء.',
        'invalid-distribution-assignment': 'معرّف التوزيع غير صالح.',
        'lab-assignment-failed': 'تعذر توزيع الطلاب ضمن سعات المخابر المحددة.',
        'invalid-distribution-group': 'الفئة المختارة غير موجودة ضمن السنة الدراسية للمادة.',
        'invalid-custom-subject': 'أدخل اسم المادة والسنة الدراسية للمادة المخصصة.',
        'invalid-subject': 'المادة المختارة غير صالحة.',
        'distribution-student-not-found': 'الطالب غير موجود ضمن هذا التوزيع.',
        'exam-distributions-server-key-missing': 'إعدادات الخادم غير مكتملة.',
      };
      throw new Error(messages[result.error ?? ''] ?? `تعذر تنفيذ العملية (${result.error ?? 'خطأ غير معروف'}).`);
    }
    return result;
  }, [supervisorPassword, supervisorUsername]);

  const refresh = useCallback(async () => {
    setLoading(true);
    setNotice('');
    try {
      const result = await request({ action: 'list' });
      setSubjects(result.subjects ?? []);
      setClasses(result.classes ?? []);
      setDistributions(result.distributions ?? []);
      if (!labsInitialized.current) {
        const savedLabs = result.distributions?.find((item) => item.labs.length > 0)?.labs;
        if (savedLabs?.length) {
          setLabs(savedLabs.map((lab) => ({ name: lab.name, capacity: String(lab.capacity) })));
        }
        labsInitialized.current = true;
      }
      setSelectedDistributionId((current) => (result.distributions ?? []).some((item) => item.id === current)
        ? current
        : result.distributions?.[0]?.id ?? '');
      setSubjectId((current) => (result.subjects ?? []).some((item) => item.id === current)
        ? current
        : result.subjects?.[0]?.id ?? customSubjectOption);
    } catch (error) {
      setNoticeType('error');
      setNotice(error instanceof Error ? error.message : 'تعذر تحميل التوزيعات.');
    } finally {
      setLoading(false);
    }
  }, [request]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (loading || !selectedYear || (!isCustomSubject && !selectedSubject)) return;
    let cancelled = false;
    setCountLoading(true);
    void request({
      action: 'count',
      subjectId: isCustomSubject ? '' : subjectId,
      studentYear: selectedYear,
      groupName,
      excludeWithoutGroup,
    }).then((result) => {
      if (!cancelled) setStudentCount(result.studentCount ?? 0);
    }).catch((error: unknown) => {
      if (cancelled) return;
      setStudentCount(0);
      setNoticeType('error');
      setNotice(error instanceof Error ? error.message : 'تعذر حساب عدد الطلاب.');
    }).finally(() => {
      if (!cancelled) setCountLoading(false);
    });
    return () => { cancelled = true; };
  }, [excludeWithoutGroup, groupName, isCustomSubject, loading, request, selectedSubject, selectedYear, subjectId]);

  const createDistribution = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaving(true);
    setNotice('');
    try {
      const result = await request({
        action: 'create',
        subjectId: isCustomSubject ? '' : subjectId,
        subjectName: selectedSubjectName,
        studentYear: selectedYear,
        groupName,
        excludeWithoutGroup,
        title,
        examDate,
        examTime,
        labs: labs.map((lab) => ({ name: lab.name, capacity: Number(lab.capacity) })),
      });
      const created = result.distribution;
      if (!created) throw new Error('لم تُرجع الخادم بيانات التوزيع المحفوظ.');
      setDistributions((current) => [created, ...current.filter((item) => item.id !== created.id)].slice(0, 50));
      setSelectedDistributionId(created.id);
      setNoticeType('success');
      setNotice(`تم توزيع ${result.studentCount ?? created.assignments.length} طالبًا عشوائيًا وحفظ التوزيع وإتاحته للطلاب.`);
    } catch (error) {
      setNoticeType('error');
      setNotice(error instanceof Error ? error.message : 'تعذر إنشاء التوزيع.');
    } finally {
      setSaving(false);
    }
  };

  const loadSavedLabSet = (distributionId: string) => {
    const savedDistribution = distributions.find((item) => item.id === distributionId);
    if (!savedDistribution) return;
    setLabs(savedDistribution.labs.map((lab) => ({ name: lab.name, capacity: String(lab.capacity) })));
    setNoticeType('success');
    setNotice(`تم تحميل مخابر «${savedDistribution.title}» ويمكنك تعديلها قبل التوزيع.`);
  };

  const startEditingLabs = (distribution: Distribution) => {
    setEditingDistributionId(distribution.id);
    setEditingLabs(distribution.labs.map((lab) => ({
      name: lab.name,
      capacity: String(lab.capacity),
      previousName: lab.name,
    })));
  };

  const saveExistingLabs = async () => {
    const distribution = distributions.find((item) => item.id === editingDistributionId);
    if (!distribution || savingLabEdits) return;
    const confirmed = window.confirm(
      'إذا حذفت مخبرًا أو خفّضت سعته، فسيُنقل الطلاب المتأثرون عشوائيًا إلى المخابر التي تتوفر فيها مقاعد. متابعة؟'
    );
    if (!confirmed) return;
    setSavingLabEdits(true);
    setNotice('');
    try {
      const result = await request({
        action: 'update-labs',
        distributionId: distribution.id,
        labs: editingLabs.map((lab) => ({
          name: lab.name,
          capacity: Number(lab.capacity),
          previousName: lab.previousName ?? '',
        })),
      });
      const updatedDistribution = result.distribution;
      if (!updatedDistribution) throw new Error('لم يُرجع الخادم بيانات التوزيع المحدّث.');
      setDistributions((current) => current.map((item) => item.id === updatedDistribution.id ? updatedDistribution : item));
      setEditingDistributionId('');
      setEditingLabs([]);
      setNoticeType('success');
      setNotice(`تم تحديث المخابر وإعادة توزيع ${result.reassignedCount ?? 0} طالبًا متأثرًا.`);
    } catch (error) {
      setNoticeType('error');
      setNotice(error instanceof Error ? error.message : 'تعذر تحديث مخابر التوزيع.');
    } finally {
      setSavingLabEdits(false);
    }
  };

  const removeStudent = async (assignment: Assignment) => {
    if (!selectedDistribution || removingStudentId) return;
    const confirmed = window.confirm(`هل تريد إزالة ${assignment.studentName} من هذا التوزيع؟`);
    if (!confirmed) return;
    setRemovingStudentId(assignment.studentId);
    setNotice('');
    try {
      const result = await request({
        action: 'remove-student',
        distributionId: selectedDistribution.id,
        studentId: assignment.studentId,
      });
      const updatedDistribution = result.distribution;
      if (!updatedDistribution) throw new Error('لم تُرجع الخادم بيانات التوزيع المحدّث.');
      setDistributions((current) => current.map((item) => item.id === updatedDistribution.id ? updatedDistribution : item));
      setNoticeType('success');
      setNotice(`تمت إزالة الطالب من التوزيع. العدد الحالي: ${result.studentCount ?? updatedDistribution.assignments.length}.`);
    } catch (error) {
      setNoticeType('error');
      setNotice(error instanceof Error ? error.message : 'تعذرت إزالة الطالب من التوزيع.');
    } finally {
      setRemovingStudentId('');
    }
  };

  const removeStudentsWithoutGroup = async () => {
    if (!selectedDistribution || !hasUngroupedAssignments || removingStudentId) return;
    const confirmed = window.confirm('هل تريد إزالة جميع الطلاب الذين لا يملكون فئة من هذا التوزيع؟');
    if (!confirmed) return;
    setRemovingStudentId('__without_group__');
    setNotice('');
    try {
      const result = await request({
        action: 'remove-without-group',
        distributionId: selectedDistribution.id,
      });
      const updatedDistribution = result.distribution;
      if (!updatedDistribution) throw new Error('لم تُرجع الخادم بيانات التوزيع المحدّث.');
      setDistributions((current) => current.map((item) => item.id === updatedDistribution.id ? updatedDistribution : item));
      setNoticeType('success');
      setNotice(result.removedCount
        ? `تمت إزالة ${result.removedCount} طالبًا بدون فئة من التوزيع.`
        : 'لا يوجد طلاب بدون فئة لإزالتهم.');
    } catch (error) {
      setNoticeType('error');
      setNotice(error instanceof Error ? error.message : 'تعذرت إزالة الطلاب بدون فئة.');
    } finally {
      setRemovingStudentId('');
    }
  };

  const exportExcel = async () => {
    if (!selectedDistribution) return;
    setExporting(true);
    try {
      const ExcelJS = await import('exceljs');
      const workbook = new ExcelJS.Workbook();
      workbook.creator = 'بوابة المعهد التقاني لطب الأسنان';
      workbook.created = new Date();
      const logoResponse = await fetch('/institute-logo.png');
      if (!logoResponse.ok) throw new Error('تعذر تحميل شعار المعهد للتصدير.');
      const logoId = workbook.addImage({ buffer: await logoResponse.arrayBuffer(), extension: 'png' });
      const sheet = workbook.addWorksheet('توزيع الطلاب', {
        views: [{ state: 'frozen', ySplit: 6, rightToLeft: true, showGridLines: false }],
        pageSetup: {
          paperSize: 9,
          orientation: 'portrait',
          fitToPage: true,
          fitToWidth: 1,
          fitToHeight: 0,
          printTitlesRow: '6:6',
          margins: { left: 0.25, right: 0.25, top: 0.45, bottom: 0.55, header: 0.2, footer: 0.25 },
        },
      });
      sheet.headerFooter.oddFooter = '&Lبوابة الطلاب | جميع الحقوق محفوظة&Rصفحة &P من &N';
      sheet.columns = [
        { header: '#', key: 'number', width: 8 },
        { header: 'المخبر', key: 'labName', width: 22 },
        { header: 'اسم الطالب', key: 'studentName', width: 34 },
        { header: 'الرقم الجامعي', key: 'studentId', width: 20 },
        { header: 'الفئة', key: 'groupName', width: 16 },
      ];
      for (const rowNumber of [1, 2, 3, 4]) sheet.mergeCells(`B${rowNumber}:E${rowNumber}`);
      sheet.getCell('B1').value = 'المعهد التقاني لطب الأسنان';
      sheet.getCell('B2').value = selectedDistribution.title;
      sheet.getCell('B3').value = `المادة: ${selectedDistribution.subject_name} · السنة: ${selectedDistribution.student_year}`;
      sheet.getCell('B4').value = `التاريخ: ${selectedDistribution.exam_date} · الوقت: ${selectedDistribution.exam_time} · الفئة: ${selectedDistribution.group_name || 'كل الفئات'}`;
      sheet.addImage(logoId, { tl: { col: 0, row: 0 }, ext: { width: 58, height: 58 } });
      sheet.getRow(1).height = 42;
      for (const rowNumber of [2, 3, 4]) sheet.getRow(rowNumber).height = 24;
      for (const rowNumber of [1, 2, 3, 4]) {
        const row = sheet.getRow(rowNumber);
        row.font = { name: 'Arial', size: rowNumber === 1 ? 16 : 12, bold: true, color: { argb: 'FF80642B' } };
        row.alignment = { vertical: 'middle', horizontal: 'center', readingOrder: 'rtl' };
      }
      const header = sheet.getRow(6);
      header.values = ['#', 'المخبر', 'اسم الطالب', 'الرقم الجامعي', 'الفئة'];
      header.height = 31;
      header.font = { name: 'Arial', size: 12, bold: true, color: { argb: 'FFFFFFFF' } };
      header.alignment = { vertical: 'middle', horizontal: 'center', readingOrder: 'rtl' };
      header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF80642B' } };
      let number = 0;
      for (const group of getLabGroups(selectedDistribution)) {
        const section = sheet.addRow([`${group.labName} · ${group.assignments.length} طالب${group.capacity ? ` / سعة ${group.capacity}` : ''}`]);
        sheet.mergeCells(`A${section.number}:E${section.number}`);
        section.height = 28;
        section.font = { name: 'Arial', size: 12, bold: true, color: { argb: 'FF604B20' } };
        section.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF2EBD8' } };
        section.alignment = { vertical: 'middle', horizontal: 'right', readingOrder: 'rtl' };
        for (const assignment of group.assignments) {
          number += 1;
          const row = sheet.addRow([
            number,
            group.labName,
            assignment.studentName,
            assignment.studentId,
            assignment.groupName || 'بدون فئة',
          ]);
          row.height = 25;
          row.font = { name: 'Arial', size: 12, color: { argb: 'FF263238' } };
          row.alignment = { vertical: 'middle', horizontal: 'center', readingOrder: 'rtl' };
          if (number % 2 === 0) {
            row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFAF8F2' } };
          }
        }
      }
      const buffer = await workbook.xlsx.writeBuffer();
      const url = URL.createObjectURL(new Blob([buffer], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `${cleanFileName(selectedDistribution.title)}.xlsx`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      setNoticeType('error');
      setNotice(error instanceof Error ? error.message : 'تعذر تصدير ملف Excel.');
    } finally {
      setExporting(false);
    }
  };

  const printPdf = async () => {
    if (!selectedDistribution) return;
    const pages = getPrintablePages(selectedDistribution);
    if (!pages.length) {
      setNoticeType('error');
      setNotice('لا يوجد طلاب في هذا التوزيع للطباعة.');
      return;
    }
    const popup = window.open('', '_blank');
    if (!popup) {
      setNoticeType('error');
      setNotice('اسمح بفتح النوافذ المنبثقة لإنشاء ملف PDF.');
      return;
    }
    popup.opener = null;
    let studentNumber = 0;
    const renderedPages = pages.map((page, pageIndex) => {
      const rows = page.assignments.map((item) => {
        studentNumber += 1;
        return `<tr><td>${studentNumber}</td><td>${escapeHtml(item.studentId)}</td><td>${escapeHtml(item.studentName)}</td><td>${escapeHtml(item.groupName || 'بدون فئة')}</td><td>${escapeHtml(page.labName)}</td></tr>`;
      }).join('');
      return `<section class="distribution-page">
        <header><img src="${window.location.origin}/institute-logo.png" alt="شعار المعهد"><div>
          <strong>المعهد التقاني لطب الأسنان</strong>
          <h1>${escapeHtml(selectedDistribution.title)}</h1>
          <p>المادة: ${escapeHtml(selectedDistribution.subject_name)} · السنة: ${escapeHtml(selectedDistribution.student_year)}</p>
          <p>التاريخ: ${escapeHtml(selectedDistribution.exam_date)} · الوقت: ${escapeHtml(selectedDistribution.exam_time)} · الفئة: ${escapeHtml(selectedDistribution.group_name || 'كل الفئات')}</p>
        </div></header>
        <h2 class="lab-heading">${escapeHtml(page.labName)} <span>· ${page.assignments.length} طالب</span></h2>
        <table><thead><tr><th>#</th><th>الرقم الجامعي</th><th>اسم الطالب</th><th>الفئة</th><th>المخبر</th></tr></thead><tbody>${rows}</tbody></table>
        <footer><span>بوابة الطلاب · جميع الحقوق محفوظة</span><span>صفحة ${pageIndex + 1} من ${pages.length}</span></footer>
      </section>`;
    }).join('');
    popup.document.open();
    popup.document.write(`<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${escapeHtml(selectedDistribution.title)}</title>
      <style>
        *{box-sizing:border-box}
        body{font-family:Arial,Tahoma,sans-serif;color:#263238;margin:0;background:#eee}
        .distribution-page{width:210mm;height:297mm;margin:0 auto 8mm;padding:12mm 13mm 9mm;background:#fff;display:flex;flex-direction:column;overflow:hidden;page-break-after:always;break-after:page}
        header{display:flex;align-items:center;gap:6mm;border-bottom:2px solid ${instituteGold};padding-bottom:4mm}
        header img{width:25mm;height:25mm;object-fit:contain}
        header strong{color:${instituteGold};font-size:12pt}
        h1{font-size:17pt;margin:2mm 0;color:${instituteGold};line-height:1.3}
        p{margin:1.5mm 0;font-size:10pt}
        .lab-heading{margin:4mm 0 2mm;padding:3mm 4mm;background:#f2ebd8;color:${instituteGold};font-size:13pt}
        .lab-heading span{font-size:11pt;font-weight:normal}
        table{width:100%;border-collapse:collapse;table-layout:fixed;font-size:10pt}
        th,td{border:1px solid #d4c9ae;padding:2.1mm 1.5mm;text-align:center;overflow-wrap:anywhere}
        th{background:${instituteGold};color:#fff}
        tbody tr:nth-child(even){background:#faf8f2}
        footer{margin-top:auto;border-top:1px solid ${instituteGoldLight};padding-top:3mm;display:flex;justify-content:space-between;color:${instituteGold};font-size:10pt}
        @media print{
          @page{size:A4 portrait;margin:0}
          body{background:#fff}
          .distribution-page{margin:0;page-break-after:always;break-after:page}
          .distribution-page:last-child{page-break-after:auto;break-after:auto}
        }
      </style></head><body>${renderedPages}</body></html>`);
    popup.document.close();
    const image = popup.document.querySelector('img');
    if (image && !image.complete) {
      await new Promise<void>((resolve) => {
        image.onload = () => resolve();
        image.onerror = () => resolve();
        window.setTimeout(resolve, 1500);
      });
    }
    popup.focus();
    popup.print();
  };

  const downloadImages = async () => {
    if (!selectedDistribution) return;
    const pages = getPrintablePages(selectedDistribution);
    if (!pages.length) {
      setNoticeType('error');
      setNotice('لا يوجد طلاب في هذا التوزيع لتنزيل صور.');
      return;
    }
    setExportingImages(true);
    setNotice('');
    try {
      const logo = new Image();
      logo.src = '/institute-logo.png';
      await new Promise<void>((resolve, reject) => {
        logo.onload = () => resolve();
        logo.onerror = () => reject(new Error('تعذر تحميل شعار المعهد لتصدير الصور.'));
      });
      const width = 2480;
      const height = 3508;
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('تعذر تجهيز لوحة الصور في هذا المتصفح.');
      const x = [140, 390, 830, 1510, 1940, 2340];
      let studentNumber = 0;
      for (let pageIndex = 0; pageIndex < pages.length; pageIndex += 1) {
        const page = pages[pageIndex];
        if (!page) continue;
        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, width, height);
        context.direction = 'rtl';
        context.textAlign = 'center';
        context.drawImage(logo, (width - 190) / 2, 72, 190, 190);
        context.fillStyle = instituteGold;
        context.font = 'bold 48px Arial, Tahoma, sans-serif';
        context.fillText('المعهد التقاني لطب الأسنان', width / 2, 325);
        context.fillStyle = instituteGoldLight;
        context.fillRect(140, 365, width - 280, 5);
        context.fillStyle = instituteGold;
        context.font = 'bold 47px Arial, Tahoma, sans-serif';
        context.fillText(selectedDistribution.title, width / 2, 455, width - 320);
        context.fillStyle = '#38352e';
        context.font = '34px Arial, Tahoma, sans-serif';
        context.fillText(`المادة: ${selectedDistribution.subject_name} · السنة: ${selectedDistribution.student_year}`, width / 2, 530, width - 300);
        context.fillText(`التاريخ: ${selectedDistribution.exam_date} · الوقت: ${selectedDistribution.exam_time} · الفئة: ${selectedDistribution.group_name || 'كل الفئات'}`, width / 2, 585, width - 300);
        context.fillStyle = '#f2ebd8';
        context.fillRect(140, 640, width - 280, 90);
        context.fillStyle = instituteGold;
        context.font = 'bold 42px Arial, Tahoma, sans-serif';
        context.fillText(`${page.labName} · ${page.assignments.length} طالب`, width / 2, 698, width - 320);

        const tableTop = 790;
        const headerHeight = 76;
        const rowHeight = 87;
        const headers = ['المخبر', 'الفئة', 'اسم الطالب', 'الرقم الجامعي', '#'];
        context.font = 'bold 33px Arial, Tahoma, sans-serif';
        context.textAlign = 'center';
        context.fillStyle = instituteGold;
        context.fillRect(x[0], tableTop, x[x.length - 1] - x[0], headerHeight);
        for (let column = 0; column < headers.length; column += 1) {
          const left = x[column] ?? 0;
          const right = x[column + 1] ?? width;
          context.strokeStyle = '#d4c9ae';
          context.strokeRect(left, tableTop, right - left, headerHeight);
          context.fillStyle = '#ffffff';
          context.fillText(headers[column] ?? '', (left + right) / 2, tableTop + 49, right - left - 15);
        }
        context.font = '30px Arial, Tahoma, sans-serif';
        for (let rowIndex = 0; rowIndex < page.assignments.length; rowIndex += 1) {
          const assignment = page.assignments[rowIndex];
          if (!assignment) continue;
          studentNumber += 1;
          const top = tableTop + headerHeight + rowIndex * rowHeight;
          context.fillStyle = rowIndex % 2 === 0 ? '#ffffff' : '#faf8f2';
          context.fillRect(x[0], top, x[x.length - 1] - x[0], rowHeight);
          const values = [page.labName, assignment.groupName || 'بدون فئة', assignment.studentName, assignment.studentId, String(studentNumber)];
          for (let column = 0; column < values.length; column += 1) {
            const left = x[column] ?? 0;
            const right = x[column + 1] ?? width;
            context.strokeStyle = '#d4c9ae';
            context.strokeRect(left, top, right - left, rowHeight);
            context.fillStyle = '#263238';
            context.fillText(values[column] ?? '', (left + right) / 2, top + 54, right - left - 18);
          }
        }
        const footerY = height - 185;
        context.fillStyle = instituteGoldLight;
        context.fillRect(140, footerY, width - 280, 3);
        context.fillStyle = instituteGold;
        context.font = 'bold 33px Arial, Tahoma, sans-serif';
        context.textAlign = 'right';
        context.fillText('بوابة الطلاب · جميع الحقوق محفوظة', width - 150, footerY + 65);
        context.textAlign = 'left';
        context.fillText(`صفحة ${pageIndex + 1} من ${pages.length}`, 150, footerY + 65);

        const blob = await new Promise<Blob>((resolve, reject) => {
          canvas.toBlob((result) => result ? resolve(result) : reject(new Error('تعذر إنشاء صورة الصفحة.')), 'image/png');
        });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `${cleanFileName(selectedDistribution.title)}-${cleanFileName(page.labName)}-page-${pageIndex + 1}-of-${pages.length}.png`;
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 5000);
        await new Promise<void>((resolve) => window.setTimeout(resolve, 250));
      }
      setNoticeType('success');
      setNotice(`تم تجهيز ${pages.length} صورة PNG عالية الدقة.`);
    } catch (error) {
      setNoticeType('error');
      setNotice(error instanceof Error ? error.message : 'تعذر تصدير صور التوزيع.');
    } finally {
      setExportingImages(false);
    }
  };

  return (
    <section className="admin-dashboard-panel exam-distribution-panel">
      <div className="admin-dashboard-heading">
        <div>
          <span className="feature-panel-kicker">إدارة الامتحانات</span>
          <h1>توزيع الطلاب على المخابر</h1>
          <p>اختر مادة مسجلة أو أضف مادة جديدة وحدد سنتها؛ راجع عدد الطلاب والسعة قبل اعتماد التوزيع العشوائي.</p>
        </div>
        <button type="button" className="action-button" onClick={() => void refresh()} disabled={loading}>
          <RefreshCw size={16} aria-hidden="true" /> تحديث
        </button>
      </div>
      {notice && <p className={`teacher-account-notice ${noticeType}`} role={noticeType === 'error' ? 'alert' : 'status'}>{notice}</p>}
      {loading ? <div className="loading-box">جارٍ تحميل المواد والتوزيعات...</div> : (
        <>
          <div className="exam-distribution-metrics" aria-live="polite">
            <article><span><Users size={17} aria-hidden="true" /> عدد الطلاب</span><strong>{countLoading ? '…' : studentCount}</strong><small>{selectedSubjectName || 'حدد المادة'} · {selectedYear || 'حدد السنة'}</small></article>
            <article><span><FlaskConical size={17} aria-hidden="true" /> السعة الكلية للمخابر</span><strong>{totalLabCapacity}</strong><small>مقعدًا حسب السعات المدخلة</small></article>
            <article className={hasCapacityShortfall ? 'insufficient' : 'sufficient'}><span><Armchair size={17} aria-hidden="true" /> المقاعد المتاحة</span><strong>{countLoading ? '…' : Math.max(0, availableSeats)}</strong><small>{hasCapacityShortfall ? `نقص ${Math.abs(availableSeats)} مقعد` : totalLabCapacity ? 'بعد توزيع طلاب الاختيار الحالي' : 'أدخل سعات المخابر لحساب المتاح'}</small></article>
          </div>

          <div className="exam-distribution-layout">
            <form className="exam-distribution-card exam-distribution-form" onSubmit={(event) => void createDistribution(event)}>
              <div className="exam-distribution-card-heading">
                <span>الخطوة ١</span><h2>المادة والسنة والفئة</h2>
                <p>يتغير عدد الطلاب تلقائيًا وفق المادة والسنة والفئة المختارة.</p>
              </div>
              <div className="exam-distribution-fields">
                <label><span>المادة</span>
                  <select value={subjectId} onChange={(event) => { setSubjectId(event.target.value); setGroupName(''); }} required>
                    {subjects.map((subject) => <option key={subject.id} value={subject.id}>{subject.name} — {subject.student_year}</option>)}
                    <option value={customSubjectOption}>＋ مادة غير موجودة بالقائمة</option>
                  </select>
                </label>
                {isCustomSubject ? (
                  <>
                    <label><span>اسم المادة الجديدة</span><input value={customSubjectName} onChange={(event) => setCustomSubjectName(event.target.value)} maxLength={150} placeholder="اكتب اسم المادة" required /></label>
                    <label><span>السنة الدراسية</span><select value={customYear} onChange={(event) => { setCustomYear(event.target.value); setGroupName(''); }}>{yearOptions.map((year) => <option key={year} value={year}>{year}</option>)}</select></label>
                  </>
                ) : (
                  <div className="exam-distribution-year-readout"><span>السنة الدراسية</span><strong>{selectedYear || '—'}</strong><small>محددة حسب المادة المختارة</small></div>
                )}
                <label><span>الفئة</span>
                  <select value={groupName} onChange={(event) => setGroupName(event.target.value)}>
                    <option value="">كل الفئات في السنة</option>
                    {availableClasses.map((item) => <option key={item.id} value={item.name}>{item.name}</option>)}
                  </select>
                </label>
                <label className="exam-distribution-exclude-option">
                  <input type="checkbox" checked={excludeWithoutGroup} onChange={(event) => setExcludeWithoutGroup(event.target.checked)} />
                  <span>استبعاد الطلاب بدون فئة</span>
                </label>
              </div>

              <div className="exam-distribution-divider" />
              <div className="exam-distribution-card-heading">
                <span>الخطوة ٢</span><h2>عنوان الامتحان وموعده</h2>
              </div>
              <label><span>عنوان التوزيع</span><input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={200} required placeholder="مثال: امتحان عملي - تعويضات سنية" /></label>
              <div className="exam-distribution-fields two-columns">
                <label><span>التاريخ</span><input type="date" value={examDate} onChange={(event) => setExamDate(event.target.value)} required /></label>
                <label><span>الوقت</span><input type="time" value={examTime} onChange={(event) => setExamTime(event.target.value)} required /></label>
              </div>

              <div className="exam-distribution-divider" />
              <div className="exam-distribution-labs-heading">
                <div className="exam-distribution-card-heading">
                  <span>الخطوة ٣</span><h2>المخابر والسعات</h2>
                  <p>التوزيع عشوائي وموزون حسب سعة كل مخبر.</p>
                </div>
                <button type="button" className="action-button" onClick={() => setLabs((current) => [...current, { name: '', capacity: '' }])}>
                  <Plus size={16} aria-hidden="true" /> إضافة مخبر
                </button>
              </div>
              {distributions.length > 0 && <label className="exam-distribution-saved-labs-select"><span>تحميل مخابر من توزيع سابق</span>
                <select value="" onChange={(event) => loadSavedLabSet(event.target.value)}>
                  <option value="">اختر توزيعًا محفوظًا لاستخدام مخابره</option>
                  {distributions.filter((item) => item.labs.length > 0).map((item) => (
                    <option key={item.id} value={item.id}>{item.title} · {item.exam_date} · {item.labs.length} مخابر</option>
                  ))}
                </select>
              </label>}
              <div className="exam-distribution-labs">
                {labs.map((lab, index) => (
                  <div className="exam-distribution-lab-row" key={index}>
                    <span className="exam-distribution-lab-number">{index + 1}</span>
                    <label><span>اسم المخبر</span><input value={lab.name} onChange={(event) => setLabs((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, name: event.target.value } : item))} maxLength={100} required placeholder={`مثال: مخبر ${index + 1}`} /></label>
                    <label><span>السعة (مقعد)</span><input type="number" min="1" max="10000" value={lab.capacity} onChange={(event) => setLabs((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, capacity: event.target.value } : item))} required /></label>
                    <button type="button" className="action-button danger" aria-label={`حذف المخبر ${index + 1}`} disabled={labs.length === 1} onClick={() => setLabs((current) => current.filter((_, itemIndex) => itemIndex !== index))}><Trash2 size={16} aria-hidden="true" /></button>
                  </div>
                ))}
              </div>
              {hasCapacityShortfall && <p className="exam-distribution-capacity-warning" role="alert">السعة أقل من عدد الطلاب بـ {studentCount - totalLabCapacity} مقعد. زد سعة المخابر قبل التوزيع.</p>}
              <button type="submit" className="action-button primary exam-distribution-submit" disabled={saving || countLoading || studentCount === 0 || !selectedSubjectName || totalLabCapacity < studentCount}>
                {saving ? 'جارٍ التوزيع والحفظ...' : 'توزيع الطلاب عشوائيًا'}
              </button>
            </form>

            <section className="exam-distribution-card exam-distribution-results">
              <div className="exam-distribution-card-heading">
                <span>السجلات</span><h2>التوزيعات المحفوظة</h2>
                <p>اعرض توزيعًا سابقًا ثم نزّله أو اطبعه.</p>
              </div>
              {distributions.length ? (
                <label><span>اختيار التوزيع</span>
                  <select value={selectedDistribution?.id ?? ''} onChange={(event) => setSelectedDistributionId(event.target.value)}>
                    {distributions.map((item) => <option key={item.id} value={item.id}>{item.title} · {item.exam_date} · {item.subject_name}</option>)}
                  </select>
                </label>
              ) : <p className="exam-distribution-empty">لا توجد توزيعات محفوظة بعد.</p>}
              {selectedDistribution && (
                <>
                  <div className="exam-distribution-summary">
                    <strong>{selectedDistribution.title}</strong>
                    <span>{selectedDistribution.subject_name} · {selectedDistribution.student_year} · {selectedDistribution.group_name || 'كل الفئات'}</span>
                    <span>{selectedDistribution.exam_date} · {selectedDistribution.exam_time} · {selectedDistribution.assignments.length} طالب</span>
                  </div>
                  <div className="exam-distribution-lab-summary">
                    {labSummaries.map((lab) => <span key={lab.name}>{lab.name}: {lab.assigned} / {lab.capacity}</span>)}
                  </div>
                  <button
                    type="button"
                    className="action-button"
                    onClick={() => startEditingLabs(selectedDistribution)}
                    disabled={savingLabEdits}
                  ><FlaskConical size={16} aria-hidden="true" /> تعديل مخابر هذا التوزيع</button>
                  {editingDistributionId === selectedDistribution.id && (
                    <div className="exam-distribution-edit-labs">
                      <div className="exam-distribution-card-heading">
                        <h2>تعديل مخابر التوزيع</h2>
                        <p>المخابر المحذوفة أو التي تقل سعتها عن عدد طلابها ستُعاد موازنتها عشوائيًا ضمن السعة المتبقية.</p>
                      </div>
                      <div className="exam-distribution-labs">
                        {editingLabs.map((lab, index) => (
                          <div className="exam-distribution-lab-row" key={`${lab.previousName ?? 'new'}-${index}`}>
                            <span className="exam-distribution-lab-number">{index + 1}</span>
                            <label><span>اسم المخبر</span><input value={lab.name} onChange={(event) => setEditingLabs((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, name: event.target.value } : item))} maxLength={100} required /></label>
                            <label><span>السعة (مقعد)</span><input type="number" min="1" max="10000" value={lab.capacity} onChange={(event) => setEditingLabs((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, capacity: event.target.value } : item))} required /></label>
                            <button type="button" className="action-button danger" aria-label={`حذف المخبر ${index + 1}`} onClick={() => setEditingLabs((current) => current.filter((_, itemIndex) => itemIndex !== index))}><Trash2 size={16} aria-hidden="true" /></button>
                          </div>
                        ))}
                      </div>
                      <button type="button" className="action-button" onClick={() => setEditingLabs((current) => [...current, { name: '', capacity: '', previousName: '' }])}>
                        <Plus size={16} aria-hidden="true" /> إضافة مخبر
                      </button>
                      <div className="exam-distribution-edit-labs-actions">
                        <button type="button" className="action-button primary" onClick={() => void saveExistingLabs()} disabled={savingLabEdits || editingLabs.length === 0}>
                          {savingLabEdits ? 'جارٍ حفظ المخابر...' : 'حفظ تعديل المخابر'}
                        </button>
                        <button type="button" className="action-button" onClick={() => { setEditingDistributionId(''); setEditingLabs([]); }} disabled={savingLabEdits}>إلغاء</button>
                      </div>
                    </div>
                  )}
                  <div className="exam-distribution-export-actions">
                    <button type="button" className="action-button primary" onClick={() => void exportExcel()} disabled={exporting}>
                      <Download size={16} aria-hidden="true" /> {exporting ? 'جارٍ تجهيز Excel...' : 'تنزيل Excel'}
                    </button>
                    <button type="button" className="action-button" onClick={() => void downloadImages()} disabled={exportingImages}>
                      <ImageDown size={16} aria-hidden="true" /> {exportingImages ? 'جارٍ تجهيز الصور...' : 'تنزيل صور عالية الدقة'}
                    </button>
                    <button type="button" className="action-button" onClick={() => void printPdf()}>
                      <Printer size={16} aria-hidden="true" /> طباعة / حفظ PDF
                    </button>
                    {hasUngroupedAssignments && <button
                      type="button"
                      className="action-button danger"
                      onClick={() => void removeStudentsWithoutGroup()}
                      disabled={Boolean(removingStudentId)}
                    ><Trash2 size={16} aria-hidden="true" />
                      {removingStudentId === '__without_group__' ? 'جارٍ إزالة الطلاب...' : 'إزالة الطلاب بدون فئة'}
                    </button>}
                  </div>
                  <div className="exam-distribution-assignment-groups">
                    {selectedLabGroups.map((group) => (
                      <section className="exam-distribution-assignment-group" key={group.labName}>
                        <h3>{group.labName}<span>{group.assignments.length} / {group.capacity || '—'} طالب</span></h3>
                        <div className="exam-distribution-table-wrap">
                          <table className="exam-distribution-assignment-table">
                            <thead><tr><th>الرقم الجامعي</th><th>اسم الطالب</th><th>الفئة</th><th>إزالة</th></tr></thead>
                            <tbody>{group.assignments.map((item) => <tr key={item.studentId}>
                              <td>{item.studentId}</td>
                              <td>{item.studentName}</td>
                              <td>{item.groupName || 'بدون فئة'}</td>
                              <td><button
                                type="button"
                                className="action-button danger exam-distribution-remove-student"
                                aria-label={`إزالة ${item.studentName} من التوزيع`}
                                title="إزالة الطالب من هذا التوزيع"
                                disabled={Boolean(removingStudentId)}
                                onClick={() => void removeStudent(item)}
                              ><Trash2 size={15} aria-hidden="true" />{removingStudentId === item.studentId ? 'جارٍ الإزالة...' : 'إزالة'}</button></td>
                            </tr>)}</tbody>
                          </table>
                        </div>
                      </section>
                    ))}
                  </div>
                </>
              )}
            </section>
          </div>
        </>
      )}
    </section>
  );
}
