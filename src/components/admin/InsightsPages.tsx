import { useState } from 'react';
import { adminApi, type Insights } from '../../lib/adminApi';
import { Bars, HeatMap, LineChart } from './charts';
import { Card, num, Page, RangePicker, Stat, Status, useLoad } from './ui';

function useInsights() {
  const [days, setDays] = useState(30);
  const { data, error, loading } = useLoad(() => adminApi.insights(days), String(days));
  return { data, error, loading, picker: <RangePicker days={days} onChange={setDays} /> };
}

const dayList = (d: Insights) => d.daily.map((x) => x.day);

export function OverviewPage() {
  const { data: d, error, loading, picker } = useInsights();
  return (
    <Page title="Overview" actions={picker}>
      {!d || error ? <Status error={error} loading={loading} /> : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <Stat label="Registered users" value={num(d.registeredUsers)} hint={`${num(d.knownGuests)} guests seen so far`} />
            <Stat label="New signups" value={num(d.current.signups)} now={d.current.signups} before={d.previous.signups} />
            <Stat label="People on calls" value={num(d.current.activePeople)} now={d.current.activePeople} before={d.previous.activePeople} />
            <Stat label="Calls" value={num(d.current.calls)} now={d.current.calls} before={d.previous.calls} />
            <Stat label="Active today" value={num(d.active.day)} hint={`${num(d.active.week)} in the last 7 days, ${num(d.active.month)} in 30`} />
            <Stat label="Total minutes" value={num(d.current.minutes)} now={d.current.minutes} before={d.previous.minutes} />
            <Stat label="Average rating" value={num(d.current.avgRating, ' / 5')} hint={`From ${num(d.current.feedbackCount)} responses`} />
            <Stat label="Gave feedback" value={num(d.current.responseRate, '%')} hint="Of everyone who was on a call" />
          </div>
          <Card title="People on calls each day">
            <LineChart
              days={dayList(d)}
              series={[
                { label: 'Registered users', color: 'series-1', values: d.daily.map((x) => x.accounts) },
                { label: 'Guests', color: 'series-2', values: d.daily.map((x) => x.guests) },
              ]}
            />
          </Card>
          <div className="grid lg:grid-cols-2 gap-4">
            <Card title="Calls started each day">
              <LineChart half days={dayList(d)} series={[{ label: 'Calls', color: 'series-1', values: d.daily.map((x) => x.calls) }]} />
            </Card>
            <Card title="Average rating each day">
              <LineChart half days={dayList(d)} max={5} series={[{ label: 'Rating', color: 'series-1', values: d.daily.map((x) => x.rating) }]} />
            </Card>
          </div>
          <Notes />
        </div>
      )}
    </Page>
  );
}

export function UsagePage() {
  const { data: d, error, loading, picker } = useInsights();
  return (
    <Page title="Usage" actions={picker}>
      {!d || error ? <Status error={error} loading={loading} /> : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <Stat label="Came back" value={num(d.retention, '%')} hint={`Of people active in the ${d.range.days} days before`} />
            <Stat label="New people" value={num(d.newPeople)} hint={`${num(d.returningPeople)} had used it before`} />
            <Stat label="Average time on a call" value={num(d.current.avgMinutesPerVisit, ' min')} now={d.current.avgMinutesPerVisit} before={d.previous.avgMinutesPerVisit} />
            <Stat label="Average people per call" value={num(d.current.avgPeoplePerCall)} now={d.current.avgPeoplePerCall} before={d.previous.avgPeoplePerCall} />
          </div>
          <div className="grid lg:grid-cols-2 gap-4">
            <Card title="How often people use MeetPlay" note={`Days each person was on a call, in the last ${d.range.days} days`}>
              <Bars rows={d.frequency.map((f) => ({ label: f.label, value: f.people }))} />
            </Card>
            <Card title="Features used" note="Share of calls that used each one">
              <Bars rows={d.features.map((f) => ({ label: f.label, value: f.percent }))} max={100} suffix="%" />
            </Card>
          </div>
          <Card title="Busiest times" note={`When people join calls, ${d.timeZone.replace(/_/g, ' ')} time`}>
            <HeatMap heat={d.heat} />
          </Card>
          <Notes />
        </div>
      )}
    </Page>
  );
}

function Notes() {
  return (
    <p className="text-xs text-muted">
      Days run midnight to midnight UTC. Guests are counted per browser, so one person on two devices counts twice.
    </p>
  );
}
