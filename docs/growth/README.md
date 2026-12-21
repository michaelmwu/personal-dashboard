# Travel With Moo in MooHQ

Open Growth on the private home screen and select a property. The four overview cards stay network-wide. For each metric the table shows its current seven-day total, the prior seven days and the absolute change. Net subscribers use the difference between snapshots. Visits are Cloudflare estimates. The report counts activities independently. A missing bucket leaves the total blank.

The web process reads the aggregate report from ~/.local/state/travel-growth/report.json on demand under the same user as the moo-infra reporting job. No provider keys are needed by MooHQ. Keep the listener behind Tailscale Serve with identity headers supplied by Serve. A missing access configuration denies report access even in development. There is no data migration. Revert the web change and restart the web service to roll back.

The screenshots below use synthetic inputs from the browser test.

![Desktop review](growth-1240.png)

![Phone review](growth-390.png)
