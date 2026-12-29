import { randomInt } from 'node:crypto';
import { NextResponse } from 'next/server';
import { createSupabaseAdminClient } from '../../../../lib/supabaseAdmin';
import { verifyFirstDegreeSupervisor } from '../../../../lib/supervisorAuth';

export const dynamic = 'force-dynamic';

type LabInput = { name: string; capacity: number };
type EditableLabInput = LabInput & { previousName: string };
type DistributionAssignment = {
  studentId: string;
  studentName: string;
  groupName: string;
  labName: string;
};
type DistributionStudent = Record<string, unknown>;
type SubjectContext = { id: string | null; name: string; year: string };

const clean = (value: unknown) => String(value ?? '').trim();
const normalizeGroup = (value: unknown) => clean(value).replace(/^فئة\s*/i, '').replace(/\s+/g, '');
const hasStudentGroup = (value: unknown) => {
  const group = normalizeGroup(value).toLocaleLowerCase();
  return Boolean(group) && !['بدونفئة', 'غيرمحدد', 'غيرمحددة', '-', '—'].includes(group);
};
const validYear = (value: string) => value === 'أولى' || value === 'ثانية';
const studentColumns = '"الرقم الجامعي", "اسم الطالب", "اسم الاب", "الكنية", "السنه الدراسية", "الفئة"';
const errorResponse = (error: string, status: number) => NextResponse.json({ success: false, error }, { status });
const databaseErrorResponse = (operation: string, error: { message: string; code?: string }) => {
  console.error(`EXAM_DISTRIBUTIONS_${operation.toUpperCase()}_FAILED:`, {
    message: error.message,
    code: error.code,
  });
  return errorResponse(operation, 500);
};
const validDate = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

const shuffle = <T,>(items: T[]) => {
  const shuffled = [...items];
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const swapIndex = randomInt(index + 1);
    [shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex], shuffled[index]];
  }
  return shuffled;
};

const readStudentsForYear = async (
  supabase: NonNullable<ReturnType<typeof createSupabaseAdminClient>>,
  year: string
) => {
  const students: DistributionStudent[] = [];
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await supabase.from('students')
      .select(studentColumns)
      .eq('السنه الدراسية', year)
      .order('الرقم الجامعي')
      .range(offset, offset + pageSize - 1);
    if (error) return { students: null, error };
    const page = (data ?? []) as DistributionStudent[];
    students.push(...page);
    if (page.length < pageSize) break;
  }
  return { students, error: null };
};

const readRosterForSubject = async (
  supabase: NonNullable<ReturnType<typeof createSupabaseAdminClient>>,
  subject: SubjectContext,
  groupName: string,
  excludeWithoutGroup: boolean
) => {
  const { students: sameYearStudents, error: yearError } = await readStudentsForYear(supabase, subject.year);
  if (yearError) return { students: null, error: yearError };
  const roster = new Map((sameYearStudents ?? []).map((student) => [clean(student['الرقم الجامعي']), student]));

  if (subject.id) {
    const carryingIds = new Set<string>();
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await supabase.from('student_subject_statuses')
        .select('student_id')
        .eq('subject_id', subject.id)
        .in('status', ['حامل', 'مرفع'])
        .range(offset, offset + 999);
      if (error) return { students: null, error };
      for (const row of data ?? []) {
        const studentId = clean(row.student_id);
        if (studentId && !roster.has(studentId)) carryingIds.add(studentId);
      }
      if ((data ?? []).length < 1000) break;
    }

    const carryingStudentIds = [...carryingIds];
    for (let offset = 0; offset < carryingStudentIds.length; offset += 250) {
      const { data, error } = await supabase.from('students')
        .select(studentColumns)
        .in('الرقم الجامعي', carryingStudentIds.slice(offset, offset + 250));
      if (error) return { students: null, error };
      for (const student of (data ?? []) as DistributionStudent[]) {
        const studentId = clean(student['الرقم الجامعي']);
        if (studentId) roster.set(studentId, student);
      }
    }
  }

  const students = [...roster.values()]
    .filter((student) => clean(student['الرقم الجامعي']))
    .filter((student) => !groupName || normalizeGroup(student['الفئة']) === normalizeGroup(groupName))
    .filter((student) => !excludeWithoutGroup || hasStudentGroup(student['الفئة']));
  return { students, error: null };
};

export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    const parsed = await request.json() as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return errorResponse('invalid-request-body', 400);
    body = parsed as Record<string, unknown>;
  } catch {
    return errorResponse('invalid-json-body', 400);
  }

  const supabase = createSupabaseAdminClient();
  if (!supabase) return errorResponse('exam-distributions-server-key-missing', 503);

  if (clean(body.action) === 'student-list') {
    const studentId = clean(body.studentId);
    const password = clean(body.password);
    if (!studentId || !password || studentId.length > 160 || password.length > 300) {
      return errorResponse('student-credentials-required', 400);
    }
    const { data: student, error: studentError } = await supabase.from('students')
      .select('"الرقم الجامعي", "كلمة السر", "اسم الطالب", "اسم الاب", "الكنية", "السنه الدراسية", "الفئة"')
      .eq('الرقم الجامعي', studentId)
      .maybeSingle();
    if (studentError) return databaseErrorResponse('student-lookup-failed', studentError);
    if (!student || clean(student['كلمة السر']) !== password) return errorResponse('student-credentials-invalid', 401);

    const year = clean(student['السنه الدراسية']);
    if (!year) return NextResponse.json({ success: true, distributions: [] });
    const { data: distributions, error } = await supabase.from('exam_distributions')
      .select('id, title, subject_name, student_year, group_name, exclude_without_group, exam_date, exam_time, labs, assignments, created_at')
      .eq('student_year', year)
      .eq('is_published', true)
      .order('created_at', { ascending: false });
    if (error) return databaseErrorResponse('student-distributions-load-failed', error);

    const studentGroup = normalizeGroup(student['الفئة']);
    const studentName = [student['اسم الطالب'], student['اسم الاب'], student['الكنية']].map(clean).filter(Boolean).join(' ');
    const studentDistributions = (distributions ?? []).flatMap((distribution) => {
      if (clean(distribution.group_name) && normalizeGroup(distribution.group_name) !== studentGroup) return [];
      const assignments = Array.isArray(distribution.assignments)
        ? distribution.assignments as DistributionAssignment[]
        : [];
      const assignment = assignments.find((item) => clean(item.studentId) === studentId);
      if (!assignment) return [];
      return [{
        id: clean(distribution.id),
        title: clean(distribution.title),
        subject: clean(distribution.subject_name),
        date: clean(distribution.exam_date),
        time: clean(distribution.exam_time),
        groupName: clean(distribution.group_name),
        labName: clean(assignment.labName),
        studentName,
      }];
    });
    return NextResponse.json({ success: true, distributions: studentDistributions }, {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  }

  const username = clean(body.supervisorUsername);
  const password = clean(body.supervisorPassword);
  if (!username || !password) return errorResponse('supervisor-credentials-required', 400);
  const verification = await verifyFirstDegreeSupervisor(supabase, username, password);
  if (verification.failed) return errorResponse('supervisor-lookup-failed', 500);
  if (!verification.valid) return errorResponse('first-degree-supervisor-required', 403);

  const action = clean(body.action);
  if (action === 'list') {
    const [subjects, classes, distributions] = await Promise.all([
      supabase.from('academic_subjects').select('id, name, student_year').order('student_year').order('name'),
      supabase.from('student_classes').select('id, name, student_year').order('student_year').order('name'),
      supabase.from('exam_distributions')
        .select('id, title, subject_name, student_year, group_name, exclude_without_group, exam_date, exam_time, labs, assignments, created_at')
        .order('created_at', { ascending: false })
        .limit(50),
    ]);
    const failed = [subjects, classes, distributions].find((result) => result.error);
    if (failed?.error) return databaseErrorResponse('list-failed', failed.error);
    return NextResponse.json({
      success: true,
      subjects: subjects.data ?? [],
      classes: classes.data ?? [],
      distributions: distributions.data ?? [],
    }, { headers: { 'Cache-Control': 'private, no-store' } });
  }

  if (action === 'remove-student' || action === 'remove-without-group') {
    const distributionId = clean(body.distributionId);
    const studentId = clean(body.studentId);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(distributionId)
      || (action === 'remove-student' && (!studentId || studentId.length > 160))) {
      return errorResponse('invalid-distribution-assignment', 400);
    }
    const { data: existing, error: lookupError } = await supabase.from('exam_distributions')
      .select('id, title, subject_name, student_year, group_name, exclude_without_group, exam_date, exam_time, labs, assignments, created_at')
      .eq('id', distributionId)
      .maybeSingle();
    if (lookupError) return databaseErrorResponse('distribution-lookup-failed', lookupError);
    if (!existing) return errorResponse('distribution-not-found', 404);
    const assignments = Array.isArray(existing.assignments)
      ? existing.assignments as DistributionAssignment[]
      : [];
    const updatedAssignments = action === 'remove-without-group'
      ? assignments.filter((assignment) => hasStudentGroup(assignment.groupName))
      : assignments.filter((assignment) => clean(assignment.studentId) !== studentId);
    if (updatedAssignments.length === assignments.length) {
      if (action === 'remove-student') return errorResponse('distribution-student-not-found', 404);
      return NextResponse.json({ success: true, distribution: existing, studentCount: assignments.length, removedCount: 0 });
    }
    const { data: distribution, error: updateError } = await supabase.from('exam_distributions')
      .update({ assignments: updatedAssignments })
      .eq('id', distributionId)
      .select('id, title, subject_name, student_year, group_name, exclude_without_group, exam_date, exam_time, labs, assignments, created_at')
      .single();
    if (updateError) return databaseErrorResponse('remove-student-failed', updateError);
    return NextResponse.json({
      success: true,
      distribution,
      studentCount: updatedAssignments.length,
      removedCount: assignments.length - updatedAssignments.length,
    });
  }

  if (action === 'update-labs') {
    const distributionId = clean(body.distributionId);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(distributionId)) {
      return errorResponse('invalid-distribution-assignment', 400);
    }
    const { data: existing, error: lookupError } = await supabase.from('exam_distributions')
      .select('id, title, subject_name, student_year, group_name, exclude_without_group, exam_date, exam_time, labs, assignments, created_at')
      .eq('id', distributionId)
      .maybeSingle();
    if (lookupError) return databaseErrorResponse('distribution-lookup-failed', lookupError);
    if (!existing) return errorResponse('distribution-not-found', 404);

    const oldLabs = Array.isArray(existing.labs) ? existing.labs as LabInput[] : [];
    const assignments = Array.isArray(existing.assignments)
      ? existing.assignments as DistributionAssignment[]
      : [];
    const rawLabs = Array.isArray(body.labs) ? body.labs : [];
    if (!rawLabs.length || rawLabs.length > 30) return errorResponse('invalid-labs', 400);
    const requestedLabs: EditableLabInput[] = rawLabs.map((value) => {
      const lab = value && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : {};
      return {
        name: clean(lab.name),
        capacity: Number(lab.capacity),
        previousName: clean(lab.previousName),
      };
    });
    const previousNames = requestedLabs.map((lab) => lab.previousName).filter(Boolean);
    const oldLabNames = new Set(oldLabs.map((lab) => clean(lab.name)));
    if (requestedLabs.some((lab) => !lab.name || lab.name.length > 100
      || !Number.isSafeInteger(lab.capacity) || lab.capacity < 1 || lab.capacity > 10000
      || lab.previousName.length > 100
      || (lab.previousName && !oldLabNames.has(lab.previousName)))
      || new Set(requestedLabs.map((lab) => lab.name.toLocaleLowerCase())).size !== requestedLabs.length
      || new Set(previousNames).size !== previousNames.length) {
      return errorResponse('invalid-labs', 400);
    }
    const capacity = requestedLabs.reduce((total, lab) => total + lab.capacity, 0);
    if (capacity < assignments.length) return errorResponse('lab-capacity-insufficient', 422);

    const remainingSeats = requestedLabs.map((lab) => ({ name: lab.name, remaining: lab.capacity }));
    const updatedAssignments: DistributionAssignment[] = [];
    const toRedistribute: DistributionAssignment[] = [];
    const targetByOldName = new Map(requestedLabs
      .filter((lab) => lab.previousName)
      .map((lab) => [lab.previousName, lab.name]));
    for (const assignment of assignments) {
      const targetName = targetByOldName.get(clean(assignment.labName));
      const target = remainingSeats.find((lab) => lab.name === targetName);
      if (target && target.remaining > 0) {
        target.remaining -= 1;
        updatedAssignments.push({ ...assignment, labName: target.name });
      } else {
        toRedistribute.push(assignment);
      }
    }

    for (const assignment of shuffle(toRedistribute)) {
      const availableSeats = remainingSeats.reduce((total, lab) => total + lab.remaining, 0);
      if (availableSeats < 1) return errorResponse('lab-assignment-failed', 500);
      let selectedSeat = randomInt(availableSeats);
      const selectedLab = remainingSeats.find((lab) => {
        if (selectedSeat < lab.remaining) return true;
        selectedSeat -= lab.remaining;
        return false;
      });
      if (!selectedLab) return errorResponse('lab-assignment-failed', 500);
      selectedLab.remaining -= 1;
      updatedAssignments.push({ ...assignment, labName: selectedLab.name });
    }

    const savedLabs = requestedLabs.map(({ name, capacity: labCapacity }) => ({ name, capacity: labCapacity }));
    const { data: distribution, error: updateError } = await supabase.from('exam_distributions')
      .update({ labs: savedLabs, assignments: updatedAssignments })
      .eq('id', distributionId)
      .select('id, title, subject_name, student_year, group_name, exclude_without_group, exam_date, exam_time, labs, assignments, created_at')
      .single();
    if (updateError) return databaseErrorResponse('update-labs-failed', updateError);
    return NextResponse.json({
      success: true,
      distribution,
      reassignedCount: toRedistribute.length,
      studentCount: updatedAssignments.length,
    });
  }

  if (!['count', 'create'].includes(action)) return errorResponse('invalid-action', 400);
  const subjectId = clean(body.subjectId);
  const groupName = clean(body.groupName);
  const excludeWithoutGroup = body.excludeWithoutGroup === true;
  if (groupName.length > 80) return errorResponse('invalid-distribution-group', 400);
  let subject: SubjectContext;
  if (subjectId) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(subjectId)) {
      return errorResponse('invalid-subject', 400);
    }
    const { data, error } = await supabase.from('academic_subjects')
      .select('id, name, student_year')
      .eq('id', subjectId)
      .maybeSingle();
    if (error) return databaseErrorResponse('subject-lookup-failed', error);
    if (!data) return errorResponse('subject-not-found', 404);
    subject = { id: clean(data.id), name: clean(data.name), year: clean(data.student_year) };
  } else {
    const customName = clean(body.subjectName);
    const studentYear = clean(body.studentYear);
    if (!validYear(studentYear) || (action === 'create' && (!customName || customName.length > 150))) {
      return errorResponse('invalid-custom-subject', 400);
    }
    subject = { id: null, name: customName || 'مادة مخصصة', year: studentYear };
  }

  if (groupName) {
    const { data: academicClass, error: classError } = await supabase.from('student_classes')
      .select('id')
      .eq('name', groupName)
      .eq('student_year', subject.year)
      .maybeSingle();
    if (classError) return databaseErrorResponse('class-lookup-failed', classError);
    if (!academicClass) return errorResponse('invalid-distribution-group', 400);
  }

  const { students, error: studentsError } = await readRosterForSubject(supabase, subject, groupName, excludeWithoutGroup);
  if (studentsError) return databaseErrorResponse('students-load-failed', studentsError);
  const uniqueStudents = students ?? [];
  if (action === 'count') {
    return NextResponse.json({
      success: true,
      studentCount: uniqueStudents.length,
      subjectName: subject.name,
      studentYear: subject.year,
      groupName,
      excludeWithoutGroup,
    }, { headers: { 'Cache-Control': 'private, no-store' } });
  }

  const title = clean(body.title);
  const examDate = clean(body.examDate);
  const examTime = clean(body.examTime);
  const labs = Array.isArray(body.labs) ? body.labs as LabInput[] : [];
  if (title.length < 3 || title.length > 200 || !validDate(examDate)
    || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(examTime) || !labs.length || labs.length > 30) {
    return errorResponse('invalid-distribution-details', 400);
  }
  const normalizedLabs = labs.map((lab) => ({
    name: clean(lab?.name),
    capacity: Number(lab?.capacity),
  }));
  if (normalizedLabs.some((lab) => !lab.name || lab.name.length > 100
    || !Number.isSafeInteger(lab.capacity) || lab.capacity < 1 || lab.capacity > 10000)
    || new Set(normalizedLabs.map((lab) => lab.name.toLocaleLowerCase())).size !== normalizedLabs.length) {
    return errorResponse('invalid-labs', 400);
  }

  const capacity = normalizedLabs.reduce((total, lab) => total + lab.capacity, 0);
  if (!uniqueStudents.length) return errorResponse('distribution-no-students', 422);
  if (capacity < uniqueStudents.length) return errorResponse('lab-capacity-insufficient', 422);

  const shuffledStudents = shuffle(uniqueStudents);
  const remainingLabSeats = normalizedLabs.map((lab) => ({ name: lab.name, remaining: lab.capacity }));
  const assignments: DistributionAssignment[] = [];
  let remainingSeats = capacity;
  for (const student of shuffledStudents) {
    let selectedSeat = randomInt(remainingSeats);
    const selectedLab = remainingLabSeats.find((lab) => {
      if (selectedSeat < lab.remaining) return true;
      selectedSeat -= lab.remaining;
      return false;
    });
    if (!selectedLab) return errorResponse('lab-assignment-failed', 500);
    selectedLab.remaining -= 1;
    remainingSeats -= 1;
    assignments.push({
      studentId: clean(student['الرقم الجامعي']),
      studentName: [student['اسم الطالب'], student['اسم الاب'], student['الكنية']].map(clean).filter(Boolean).join(' '),
      groupName: clean(student['الفئة']),
      labName: selectedLab.name,
    });
  }

  const { data: distribution, error: saveError } = await supabase.from('exam_distributions')
    .insert({
      subject_id: subject.id,
      subject_name: subject.name,
      student_year: subject.year,
      group_name: groupName,
      exclude_without_group: excludeWithoutGroup,
      title,
      exam_date: examDate,
      exam_time: examTime,
      labs: normalizedLabs,
      assignments,
      created_by: username,
      is_published: true,
    })
    .select('id, title, subject_name, student_year, group_name, exclude_without_group, exam_date, exam_time, labs, assignments, created_at')
    .single();
  if (saveError) return databaseErrorResponse('save-failed', saveError);
  return NextResponse.json({ success: true, distribution, studentCount: assignments.length }, { status: 201 });
}
