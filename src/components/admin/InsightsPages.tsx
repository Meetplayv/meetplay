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
            <Stat label="Registered users"
              tip="Everyone who has signed in with an account, ever. The date range does not change this number. Guests join without an account."
              value={num(d.registeredUsers)} hint={`${num(d.knownGuests)} guests seen so far`} />
            <Stat label="New signups"
              tip="Accounts created in the selected period. The comparison is with the same number of days just before it."
              value={num(d.current.signups)} now={d.current.signups} before={d.previous.signups} />
            <Stat label="People on calls"
              tip="Different people who were on at least one call in the selected period, registered or guest. Someone on five calls counts once."
              value={num(d.current.activePeople)} now={d.current.activePeople} before={d.previous.activePeople} />
            <Stat label="Calls"
              tip="Calls started in the selected period. A call starts when the first person connects, so a meeting nobody joined is not counted."
              value={num(d.current.calls)} now={d.current.calls} before={d.previous.calls} />
            <Stat label="Active today"
              tip="Different people who have been on a call since midnight UTC. They may have left already, so this is not the number on a call right now."
              value={num(d.active.day)} hint={`${num(d.active.week)} in the last 7 days, ${num(d.active.month)} in 30`} />
            <Stat label="Total minutes"
              tip="Time on calls added up for every person. Three people on a 10-minute call make 30 minutes. Older calls with no recorded duration are left out."
              value={num(d.current.minutes)} now={d.current.minutes} before={d.previous.minutes} />
            <Stat label="Average rating"
              tip="The average of all star ratings given in the selected period, from 1 to 5."
              value={num(d.current.avgRating, ' / 5')} hint={`From ${num(d.current.feedbackCount)} responses`} />
            <Stat label="Gave feedback"
              tip="Ratings received, as a share of how many could have been given. Each person can answer once per call, so someone on three calls counts three times."
              value={num(d.current.responseRate, '%')} hint="Of everyone who was on a call" />
          </div>
          <Card title="People on calls each day"
            tip="Different people who were on a call that day. Someone on several calls in one day counts once for that day."
          >
            <LineChart
              days={dayList(d)}
              series={[
                { label: 'Registered users', color: 'series-1', values: d.daily.map((x) => x.accounts) },
                { label: 'Guests', color: 'series-2', values: d.daily.map((x) => x.guests) },
              ]}
            />
          </Card>
          <div className="grid lg:grid-cols-2 gap-4">
            <Card title="Calls started each day"
              tip="Each call is counted on the day its first person connected."
            >
              <LineChart half days={dayList(d)} series={[{ label: 'Calls', color: 'series-1', values: d.daily.map((x) => x.calls) }]} />
            </Card>
            <Card title="Average rating each day"
              tip="The average star rating given that day. Days with no feedback are left blank."
            >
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
            <Stat label="Came back"
              tip="Of the people on a call in the period before this one, the share who were on a call again in this period. With 30 days selected, that compares the last 30 days with the 30 before."
              value={num(d.retention, '%')} hint={`Of people active in the ${d.range.days} days before`} />
            <Stat label="New people"
              tip="People whose first ever call was in the selected period, registered or guest. A guest who switches browser or clears it looks new again."
              value={num(d.newPeople)} hint={`${num(d.returningPeople)} had used it before`} />
            <Stat label="Average time on a call"
              tip="How long one person stays on one call, on average. If they leave and rejoin, the time is added together. Older calls with no recorded duration are left out."
              value={num(d.current.avgMinutesPerVisit, ' min')} now={d.current.avgMinutesPerVisit} before={d.previous.avgMinutesPerVisit} />
            <Stat label="Average people per call"
              tip="Different people who joined each call, on average. They may not all have been there at the same time."
              value={num(d.current.avgPeoplePerCall)} now={d.current.avgPeoplePerCall} before={d.previous.avgPeoplePerCall} />
          </div>
          <div className="grid lg:grid-cols-2 gap-4">
            <Card title="How often people use MeetPlay"
              tip="Each person is in one group, by how many different days they were on a call. Several calls on the same day count as one day."
              note={`Days each person was on a call, in the last ${d.range.days} days`}>
              <Bars rows={d.frequency.map((f) => ({ label: f.label, value: f.people }))} />
            </Card>
            <Card title="Features used"
              tip="Captions count once some speech was captioned, games once someone answered, chat once a message was sent, and recording once one was made. One use is enough for the call to count."
              note="Share of calls that used each one">
              <Bars rows={d.features.map((f) => ({ label: f.label, value: f.percent }))} max={100} suffix="%" />
            </Card>
          </div>
          <Card title="Busiest times"
            tip="How many people joined in each hour of the week, added up over the selected period. Stronger colour means busier."
            note={`When people join calls, ${d.timeZone.replace(/_/g, ' ')} time`}>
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
