<?php

/**
 * Baithak: how long each save of a booking takes, in baithak-files/save.log. Times are IST.
 *
 * Every save writes two lines with the same booking ID and click time:
 * - "saved", from the server: when the request arrived and when the booking was in the database.
 * - "screen", from the app: how long the user waited for the reply and for the form to close (this includes file uploads).
 * The click time comes from the user's own clock, which can be wrong. The waiting times do not depend on it.
 * Internet time = "reply after" of the screen line minus "server" of the saved line.
 */
class BaithakSaveLog
{
    public const KINDS = ['new', 'edit', 'payment', 'cancel'];

    /** Call right after the database has the change. */
    public static function Saved(string $ref): void
    {
        $saved = microtime(true);
        $received = (float)$_SERVER['REQUEST_TIME_FLOAT'];
        // The app sends "kind;click time in milliseconds". Other API clients send nothing.
        [$kind, $clicked] = array_pad(explode(';', (string)($_SERVER['HTTP_X_BAITHAK_SAVE'] ?? ''), 2), 2, '');
        $known = in_array($kind, self::KINDS, true) && preg_match('/^\d{13}$/', $clicked);
        self::Write($ref, $known ? $kind : 'api', $known ? (int)$clicked : null, sprintf(
            'saved | received %s | in database %s | server %d ms',
            self::Time($received),
            self::Time($saved),
            round(($saved - $received) * 1000)
        ));
    }

    public static function Screen(string $ref, string $kind, int $clicked, int $reply, int $closed, int $files, string $by): void
    {
        self::Write($ref, $kind, $clicked, sprintf('screen | reply after %d ms | form closed after %d ms | files %d | %s', $reply, $closed, $files, $by));
    }

    // A problem with the log must never stop a save.
    private static function Write(string $ref, string $kind, ?int $clicked, string $text): void
    {
        $line = "$ref | $kind | clicked " . ($clicked === null ? '-' : self::Time($clicked / 1000)) . " | $text";
        @file_put_contents(ROOT_DIR . 'baithak-files/save.log', preg_replace('/\s+/', ' ', $line) . "\n", FILE_APPEND | LOCK_EX);
    }

    private static function Time(float $seconds): string
    {
        return DateTime::createFromFormat('U.u', sprintf('%.6F', $seconds))->setTimezone(new DateTimeZone('Asia/Kolkata'))->format('Y-m-d H:i:s.v');
    }
}

class BaithakSaveLogWebService
{
    public function __construct(private readonly IRestServer $server)
    {
    }

    /** The app reports the waiting times of one save. */
    public function Add($referenceNumber)
    {
        $r = $this->server->GetRequest();
        $numbers = [$r->clicked ?? null, $r->reply ?? null, $r->closed ?? null, $r->files ?? null];
        $valid = array_filter($numbers, static fn($n): bool => is_int($n) && $n >= 0 && $n < 10 ** 13) === $numbers;
        if (!$valid || !in_array($r->kind ?? null, BaithakSaveLog::KINDS, true) || !preg_match('/^\w{1,50}$/', (string)$referenceNumber)) {
            $this->server->WriteResponse(new FailedResponse(['The times could not be read.']), RestResponse::BAD_REQUEST_CODE);
            return;
        }
        $session = $this->server->GetSession();
        BaithakSaveLog::Screen((string)$referenceNumber, $r->kind, ...[...$numbers, trim($session->FirstName . ' ' . $session->LastName)]);
        $this->server->WriteResponse(new RestResponse());
    }
}
