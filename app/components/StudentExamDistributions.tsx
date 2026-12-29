'use client';

import { useEffect, useState } from 'react';

type StudentDistribution = {
  id: string;
  title: string;
  subject: string;
  date: string;
  time: string;
  groupName: string;
  labName: string;
  studentName: string;
};

type Props = { studentId: string; password: string };

export default function StudentExamDistributions({ studentId, password }: Props) {
  const [distributions, setDistributions] = useState<StudentDistribution[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      setError('');
      try {
        const response = await fetch('/api/supervisor/exam-distributions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          cache: 'no-store',
          body: JSON.stringify({ action: 'student-list', studentId, password }),
        });
        const result = await response.json() as {
          success?: boolean;
          error?: string;
          distributions?: StudentDistribution[];
        };
        if (!response.ok || !result.success) throw new Error('تعذر تحميل توزيعات الامتحانات.');
        if (!cancelled) setDistributions(result.distributions ?? []);
      } catch (cause) {
        if (!cancelled) setError(cause instanceof Error ? cause.message : 'تعذر تحميل توزيعات الامتحانات.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => { cancelled = true; };
  }, [password, studentId]);

  return (
    <section className="student-exam-distributions" aria-labelledby="student-exam-distributions-title">
      <div>
        <span className="feature-panel-kicker">الامتحانات العملية</span>
        <h2 id="student-exam-distributions-title">توزيع المخابر</h2>
        <p>يمكنك مراجعة عنوان الامتحان وموعده والمخبر المخصص لك.</p>
      </div>
      {loading ? <div className="loading-box">جارٍ تحميل التوزيعات...</div>
        : error ? <p className="teacher-account-notice error" role="alert">{error}</p>
          : distributions.length ? (
            <div className="student-exam-distribution-list">
              {distributions.map((item) => (
                <article className="student-exam-distribution-card" key={item.id}>
                  <div><span>عنوان التوزيع</span><strong>{item.title}</strong></div>
                  <div><span>المادة</span><strong>{item.subject}</strong></div>
                  <div><span>الموعد</span><strong>{item.date} · {item.time}</strong></div>
                  <div><span>الفئة</span><strong>{item.groupName || 'كل الفئات'}</strong></div>
                  <div className="student-exam-assigned-lab"><span>المخبر المخصص لك</span><strong>{item.labName}</strong></div>
                </article>
              ))}
            </div>
          ) : <p className="no-data">لا توجد توزيعات امتحانات منشورة لك حاليًا.</p>}
    </section>
  );
}
