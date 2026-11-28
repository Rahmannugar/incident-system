# Payment retrieval errors

Use the incident time window to compare Gateway `payment.get` failures with Payment
RPC error codes and durations. Follow matching request/trace IDs into Payment and
its Order/Identity dependencies. A successful order read does not prove Payment
storage is healthy.

Check whether timeouts correlate with database error categories or SQLSTATE in
Payment logs. Compare healthy requests before and after the window. Distinguish
storage/dependency failures from a declined payment: retrieval errors do not change
the recorded financial outcome.

Report the observed failure boundary and evidence references. State uncertainty
when logs cannot identify the database or transport cause. Investigation is read-only.
