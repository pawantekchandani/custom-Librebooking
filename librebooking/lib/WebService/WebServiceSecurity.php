<?php

require_once(ROOT_DIR . 'Domain/Access/UserSessionRepository.php');

class WebServiceSecurity
{
    /**
     * @var IUserSessionRepository
     */
    private $repository;

    public function __construct(IUserSessionRepository $repository)
    {
        $this->repository = $repository;
    }

    public function HandleSecureRequest(IRestServer $server, $requireAdminRole = false)
    {
        $apiToken = ApiTokens::FromRequest($server);
        if ($apiToken !== null) {
            return $this->HandleApiToken($server, $apiToken, $requireAdminRole);
        }

        $sessionToken = $server->GetHeader(WebServiceHeaders::SESSION_TOKEN);
        $userId = $server->GetHeader(WebServiceHeaders::USER_ID);

        Log::Debug('Handling secure request. url=%s, userId=%s, sessionToken=%s', $_SERVER['REQUEST_URI'], $userId, $sessionToken);

        if (empty($sessionToken) || empty($userId)) {
            Log::Debug('Empty token or userId');
            return false;
        }

        $session = $this->repository->LoadBySessionToken($sessionToken);

        if ($session != null && $session->IsExpired()) {
            Log::Debug('Session is expired');
            $this->repository->Delete($session);
            return false;
        }

        if ($session == null || $session->UserId != $userId) {
            Log::Debug('Session token does not match user session token');
            return false;
        }

        if ($requireAdminRole && !$session->IsAdmin) {
            Log::Debug('Route is limited to application administrators and this user is not an admin');
            return false;
        }

        $session->ExtendSession();
        $this->repository->Update($session);
        $server->SetSession($session);

        Log::Debug('Secure request was authenticated');

        return true;
    }

    /** Baithak: signs the request in as the owner of a long-lived API token. */
    private function HandleApiToken(IRestServer $server, string $rawToken, bool $requireAdminRole): bool
    {
        $token = ApiTokens::Find($rawToken);
        if ($token === null) {
            Log::Debug('Unknown API token');
            return false;
        }
        ApiTokens::$current = $token;
        if ($token['problem'] !== '') {
            Log::Debug('API token %s refused: %s', $token['token_id'], $token['problem']);
            return false;
        }

        $userSession = PluginManager::Instance()->LoadAuthentication()->Login($token['username'], new WebServiceLoginContext());
        if (!$userSession->IsLoggedIn()) {
            return false;
        }
        $session = WebServiceUserSession::FromSession($userSession);
        if ($requireAdminRole && !$session->IsAdmin) {
            return false;
        }
        ApiTokens::Touch((int)$token['token_id']);
        $server->SetSession($session);
        Log::Debug('Secure request was authenticated with API token %s', $token['token_id']);

        return true;
    }
}
