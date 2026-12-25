<?php

/**
 * Baithak booking rules, checked on the server for every API create, update and delete,
 * so that no app or API token can get around them.
 *
 * Booking details live in the reservation description as "Key: value" lines.
 * "Payment: date | amount | by | mode" and "Edit: time | by | reason" lines repeat.
 * A booking is confirmed once it has an advance payment, and tentative until then, with no time limit.
 *
 * 1. A slot can have many tentative bookings, but nothing else once one booking in it is confirmed.
 * 2. Only the admin can cancel a booking, confirmed or tentative. Supervisors (the Supervisors group)
 *    are employees: they are in Administrators but cannot cancel either.
 * 3. Every change to a booking needs an "Edit" line with a reason, and only admin and supervisors can edit.
 *    The one change without a reason is adding advance payments, which carry their own date and name.
 */
class BaithakBookingRules
{
    public const MIN_REASON = 5;

    /** Returns [payment lines, edit lines, other lines, total advance] of a description. */
    public static function Parse(?string $description): array
    {
        $payments = $edits = $other = [];
        $legacyAdvance = 0;
        foreach (preg_split('/\r\n|\r|\n/', (string)$description) as $line) {
            $line = rtrim($line);
            // Older bookings have a "Hold until" line. It means nothing now: a booking stays tentative until an advance comes.
            if ($line === '' || str_starts_with($line, 'Hold until:')) {
                continue;
            }
            if (str_starts_with($line, 'Payment:')) {
                $payments[] = $line;
            } elseif (str_starts_with($line, 'Edit:')) {
                $edits[] = $line;
            } elseif (str_starts_with($line, 'Advance:')) {
                $legacyAdvance = (int)preg_replace('/\D/', '', substr($line, 8));
            } else {
                $other[] = $line;
            }
        }
        $total = 0;
        foreach ($payments as $p) {
            $parts = array_map('trim', explode('|', substr($p, 8)));
            $total += (int)preg_replace('/\D/', '', $parts[1] ?? '0');
        }
        return [$payments, $edits, $other, $payments ? $total : $legacyAdvance];
    }

    public static function IsConfirmed(?string $description): bool
    {
        return self::Parse($description)[3] > 0;
    }

    private static function rows(string $sql, array $params): array
    {
        $c = new AdHocCommand($sql);
        foreach ($params as $k => $v) {
            $c->AddParameter(new Parameter($k, $v));
        }
        $reader = ServiceLocator::GetDatabase()->Query($c);
        $out = [];
        while ($row = $reader->GetRow()) {
            $out[] = $row;
        }
        $reader->Free();
        return $out;
    }

    /** The stored booking for a reference number, or null. */
    private static function Stored(string $ref): ?array
    {
        $rows = self::rows(
            'SELECT s.description, s.title, i.start_date, i.end_date, rr.resource_id
             FROM `reservation_instances` i JOIN `reservation_series` s ON s.series_id = i.series_id
             JOIN `reservation_resources` rr ON rr.series_id = s.series_id
             WHERE i.reference_number = @ref AND s.status_id IN (1, 3) LIMIT 1',
            ['@ref' => $ref]
        );
        return $rows[0] ?? null;
    }

    private static function utc($isoTime): ?string
    {
        try {
            return (new DateTime((string)$isoTime))->setTimezone(new DateTimeZone('UTC'))->format('Y-m-d H:i:s');
        } catch (Exception) {
            return null;
        }
    }

    /** Rule 1. Returns an error text, or null when the slot is free for this booking. */
    private static function SlotError($resourceId, ?string $startUtc, ?string $endUtc, string $excludeRef): ?string
    {
        if (!$resourceId || !$startUtc || !$endUtc) {
            return null;
        }
        $others = self::rows(
            'SELECT s.description FROM `reservation_instances` i JOIN `reservation_series` s ON s.series_id = i.series_id
             JOIN `reservation_resources` rr ON rr.series_id = s.series_id
             WHERE rr.resource_id = @res AND s.status_id IN (1, 3) AND i.start_date < @end AND i.end_date > @start AND i.reference_number <> @ref',
            ['@res' => (int)$resourceId, '@start' => $startUtc, '@end' => $endUtc, '@ref' => $excludeRef]
        );
        foreach ($others as $o) {
            if (self::IsConfirmed($o['description'])) {
                return 'This slot already has a confirmed booking. Pick another hall, date or slot.';
            }
        }
        return null;
    }

    public const MAX_NOTE_WORDS = 1000;

    /** Notes and private notes can have at most 1000 words each. Returns an error text or null. */
    public static function NotesError(?string $description): ?string
    {
        foreach (explode("\n", (string)$description) as $line) {
            foreach (['Notes:' => 'Notes', 'Private notes:' => 'Internal/Private notes'] as $key => $label) {
                if (!str_starts_with($line, $key)) {
                    continue;
                }
                $words = preg_split('/\s+/u', trim(substr($line, strlen($key))), -1, PREG_SPLIT_NO_EMPTY);
                if (count($words) > self::MAX_NOTE_WORDS) {
                    return $label . ' can have at most ' . self::MAX_NOTE_WORDS . ' words.';
                }
            }
        }
        return null;
    }

    public const PAY_MODES = ['Cash', 'UPI', 'Bank transfer', 'Card', 'Cheque'];

    /** Every new or changed payment line needs a payment mode. Unchanged lines saved before modes existed may stay without one. */
    private static function ModeError(array $newPayments, array $oldPayments): ?string
    {
        foreach ($newPayments as $line) {
            if (in_array($line, $oldPayments, true)) {
                continue;
            }
            $parts = array_map('trim', explode('|', substr($line, 8)));
            if (!in_array($parts[3] ?? '', self::PAY_MODES, true)) {
                return 'Choose the payment mode (cash, UPI, bank transfer, card or cheque) for each payment.';
            }
        }
        return null;
    }

    public static function CheckCreate($request): ?string
    {
        $notes = self::NotesError($request->description ?? '');
        if ($notes !== null) {
            return $notes;
        }
        $mode = self::ModeError(self::Parse($request->description ?? '')[0], []);
        if ($mode !== null) {
            return $mode;
        }
        return self::SlotError(
            $request->resourceId ?? null,
            self::utc($request->startDateTime ?? ''),
            self::utc($request->endDateTime ?? ''),
            ''
        );
    }

    /** Rules 1 and 3. Returns [HTTP code, error text], or null when the update is allowed. */
    public static function CheckUpdate(WebServiceUserSession $session, string $ref, $request): ?array
    {
        $old = self::Stored($ref);
        if ($old === null) {
            return null; // LibreBooking reports the missing booking itself.
        }
        $notes = self::NotesError($request->description ?? '');
        if ($notes !== null) {
            return [RestResponse::BAD_REQUEST_CODE, $notes];
        }
        [$oldPay, $oldEdits, $oldOther] = self::Parse($old['description']);
        [$newPay, $newEdits, $newOther] = self::Parse($request->description ?? '');
        $mode = self::ModeError($newPay, $oldPay);
        if ($mode !== null) {
            return [RestResponse::BAD_REQUEST_CODE, $mode];
        }
        $start = self::utc($request->startDateTime ?? '');
        $end = self::utc($request->endDateTime ?? '');
        $resource = $request->resourceId ?? null;

        $addedEdits = count($newEdits) - count($oldEdits);
        $sameOldEdits = array_slice($newEdits, 0, count($oldEdits)) === $oldEdits;
        $sameOldPayments = array_slice($newPay, 0, count($oldPay)) === $oldPay;

        if ($addedEdits === 1 && $sameOldEdits) {
            if (!$session->IsAdmin) {
                return [RestResponse::FORBIDDEN_CODE, 'Only admin and supervisors can edit a booking.'];
            }
            $parts = array_map('trim', explode('|', substr(end($newEdits), 5)));
            if (mb_strlen($parts[2] ?? '') < self::MIN_REASON) {
                return [RestResponse::BAD_REQUEST_CODE, 'Every edit needs a reason of at least ' . self::MIN_REASON . ' characters.'];
            }
        } else {
            $onlyPaymentsAdded = $addedEdits === 0 && $sameOldEdits && $sameOldPayments && count($newPay) >= count($oldPay)
                && $newOther === $oldOther
                && (string)($request->title ?? '') === (string)$old['title']
                && (int)$resource === (int)$old['resource_id']
                && $start === $old['start_date'] && $end === $old['end_date'];
            if (!$onlyPaymentsAdded) {
                return [RestResponse::BAD_REQUEST_CODE, 'Every edit needs a reason. Add one "Edit: time | name | reason" line and keep the earlier history lines.'];
            }
        }

        $slot = self::SlotError($resource, $start, $end, $ref);
        return $slot ? [RestResponse::BAD_REQUEST_CODE, $slot] : null;
    }

    /** True when the user is in the Supervisors group. */
    public static function IsSupervisor(WebServiceUserSession $session): bool
    {
        return (bool)self::rows(
            'SELECT 1 FROM `user_groups` ug JOIN `groups` g ON g.group_id = ug.group_id WHERE ug.user_id = @user AND g.name = @name LIMIT 1',
            ['@user' => (int)$session->UserId, '@name' => 'Supervisors']
        );
    }

    /** Rule 2. Returns an error text, or null when the delete is allowed. */
    public static function CheckDelete(WebServiceUserSession $session, string $ref): ?string
    {
        if (!$session->IsAdmin || self::IsSupervisor($session)) {
            return 'Only the admin can cancel a booking.';
        }
        return null;
    }
}
