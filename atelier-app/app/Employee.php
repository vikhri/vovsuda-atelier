<?php

namespace App;

use Illuminate\Foundation\Auth\User;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;

/**
 * Сотрудник ателье. Состояния: приглашён (пароль ещё не задан), действует, заблокирован.
 * session_version растёт при блокировке и смене пароля: сессии с прежним значением завершаются.
 */
class Employee extends User
{
    public const ROLES = ['admin' => 'Администратор', 'master' => 'Мастер'];
    public const STATES = ['active' => 'Действует', 'invited' => 'Приглашение', 'blocked' => 'Блокировка'];
    /** Ссылка-приглашение и ссылка для нового пароля действуют столько часов. */
    public const LINK_HOURS = 72;
    /** Демо-учётки локального запуска. На стенде и в пилоте их быть не должно. */
    public const DEMO_DOMAIN = 'atelier.test';
    public const DEMO_PASSWORDS = ['demo-admin', 'demo-master'];

    protected $hidden = ['password', 'invite_token'];

    protected $casts = [
        'activated_at' => 'datetime',
        'blocked_at' => 'datetime',
        'invite_expires_at' => 'datetime',
        'session_version' => 'integer',
        'events_seen' => 'integer',
    ];

    public function isAdmin(): bool
    {
        return $this->role === 'admin';
    }

    /** Стадии, примерки и отметки получения ведут и администратор, и мастер. */
    public function canMoveStages(): bool
    {
        return in_array($this->role, ['admin', 'master'], true);
    }

    public function state(): string
    {
        return match (true) {
            $this->blocked_at !== null => 'blocked',
            $this->activated_at === null => 'invited',
            default => 'active',
        };
    }

    /** Войти можно только действующему сотруднику с заданным паролем. */
    public function canSignIn(): bool
    {
        return $this->state() === 'active' && $this->password !== '';
    }

    public static function isDemoEmail(string $email): bool
    {
        return str_ends_with(Str::lower(trim($email)), '@'.self::DEMO_DOMAIN);
    }

    /** Одноразовая ссылка: в БД хранится только хеш, прежняя ссылка перестаёт действовать. */
    public function issueLink(): array
    {
        $token = Str::random(48);
        $this->forceFill([
            'invite_token' => hash('sha256', $token),
            'invite_expires_at' => now()->addHours(self::LINK_HOURS),
        ])->save();

        return ['email' => $this->email, 'url' => url('/atelier/invite/'.$token),
            'expires_at' => $this->invite_expires_at->toDateTimeString(), 'reset' => $this->activated_at !== null];
    }

    public static function byLink(string $token, bool $lock = false): ?self
    {
        $employee = self::query()->where('invite_token', hash('sha256', $token))
            ->when($lock, fn ($query) => $query->lockForUpdate())->first();

        return $employee && $employee->blocked_at === null && $employee->invite_expires_at?->isFuture()
            ? $employee : null;
    }

    /** Запись в журнал сотрудников: кто, что и когда изменил. */
    public function record(string $action, ?string $from, ?string $to, int $by): void
    {
        DB::table('employee_changes')->insert([
            'employee_id' => $this->id, 'action' => $action, 'from_value' => $from, 'to_value' => $to,
            'created_by' => $by, 'created_at' => now(),
        ]);
    }
}
