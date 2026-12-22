<?php

namespace App;

use Illuminate\Foundation\Http\Middleware\ValidateCsrfToken;
use Symfony\Component\HttpFoundation\Cookie;

/** CSRF-cookie со своим именем, чтобы не пересекаться с XSRF-TOKEN других приложений домена. */
class Csrf extends ValidateCsrfToken
{
    public static function cookieName(): string
    {
        return 'vovsuda_atelier_xsrf_'.app()->environment();
    }

    protected function newCookie($request, $config)
    {
        $cookie = parent::newCookie($request, $config);

        return new Cookie(static::cookieName(), $cookie->getValue(), $cookie->getExpiresTime(),
            $cookie->getPath(), $cookie->getDomain(), $cookie->isSecure(), false, false,
            $cookie->getSameSite(), $cookie->isPartitioned());
    }
}
