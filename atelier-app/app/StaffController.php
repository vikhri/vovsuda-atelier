<?php

namespace App;

use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Str;
use Illuminate\Validation\Rule;
use Inertia\Inertia;
use Inertia\Response;

/** Сотрудники: приглашение, ссылка для нового пароля, роль, блокировка. Только администратор. */
class StaffController
{
    private const STATE_ORDER = ['active' => 0, 'invited' => 1, 'blocked' => 2];

    private static function admin(Request $request): Employee
    {
        abort_unless($request->user()->isAdmin(), 403);
        return $request->user();
    }

    /** Строка сотрудника под блокировкой. Себя администратор не блокирует и не понижает. */
    private static function lock(int $id, Employee $by, bool $notSelf = false): Employee
    {
        $employee = Employee::query()->lockForUpdate()->find($id);
        abort_unless($employee, 404);
        if ($notSelf && $employee->id === $by->id) {
            Orders::reject('employee', 'Свою учётку меняет другой администратор');
        }
        return $employee;
    }

    public function index(Request $request): Response
    {
        $me = self::admin($request);
        $history = DB::table('employee_changes')
            ->join('employees', 'employees.id', '=', 'employee_changes.created_by')
            ->select('employee_changes.*', 'employees.email as author')
            ->orderBy('employee_changes.id')->get()->groupBy('employee_id');
        $staff = Employee::query()->get()
            ->sortBy(fn (Employee $e) => [self::STATE_ORDER[$e->state()], Str::lower($e->name ?: $e->email)])
            ->map(fn (Employee $e) => [
                'id' => $e->id, 'name' => $e->name, 'email' => $e->email, 'role' => $e->role,
                'state' => $e->state(), 'self' => $e->id === $me->id,
                // Срок действующей ссылки; истёкшая и погашенная блокировкой не показываются.
                'link_expires_at' => $e->invite_token && $e->invite_expires_at?->isFuture()
                    ? $e->invite_expires_at->toDateTimeString() : null,
                'history' => $history->get($e->id, collect())->map(fn ($change) => [
                    'action' => $change->action, 'from' => $change->from_value, 'to' => $change->to_value,
                    'author' => $change->author, 'created_at' => $change->created_at,
                ])->values(),
            ])->values();

        return Inertia::render('Staff', [
            'staff' => $staff,
            'roles' => Employee::ROLES,
            'states' => Employee::STATES,
            // Ссылку видно один раз, сразу после выдачи: в БД хранится только её хеш.
            'link' => $request->session()->get('staff_link'),
        ]);
    }

    public function invite(Request $request)
    {
        $me = self::admin($request);
        $request->merge(['email' => Str::lower(trim((string) $request->input('email')))]);
        $data = $request->validate([
            'name' => 'required|string|max:120',
            'email' => ['required', 'email', 'max:255', Rule::unique('employees', 'email'),
                function ($attribute, $value, $fail) {
                    if (!app()->environment('local', 'testing') && Employee::isDemoEmail($value)) {
                        $fail('Демо-почта на стенде запрещена');
                    }
                }],
            'role' => ['required', 'string', Rule::in(array_keys(Employee::ROLES))],
        ]);

        $link = DB::transaction(function () use ($data, $me) {
            $employee = Employee::forceCreate($data + ['password' => '']);
            $employee->record('invite', null, $data['role'], $me->id);
            return $employee->issueLink();
        });
        return redirect('/atelier/staff')->with('staff_link', $link);
    }

    /** Новая ссылка: приглашённому — повторное приглашение, действующему — смена пароля. Прежняя ссылка гаснет. */
    public function link(Request $request, int $id)
    {
        $me = self::admin($request);
        $link = DB::transaction(function () use ($id, $me) {
            $employee = self::lock($id, $me);
            if ($employee->state() === 'blocked') {
                Orders::reject('employee', 'Сначала разблокируйте сотрудника');
            }
            $employee->record($employee->state() === 'invited' ? 'invite_link' : 'password_link', null, null, $me->id);
            return $employee->issueLink();
        });
        return redirect('/atelier/staff')->with('staff_link', $link);
    }

    public function role(Request $request, int $id)
    {
        $me = self::admin($request);
        $role = $request->validate(['role' => ['required', 'string', Rule::in(array_keys(Employee::ROLES))]])['role'];
        DB::transaction(function () use ($id, $me, $role) {
            $employee = self::lock($id, $me, notSelf: true);
            if ($employee->role === $role) {
                return; // Повтор не создаёт запись.
            }
            $employee->record('role', $employee->role, $role, $me->id);
            $employee->forceFill(['role' => $role])->save();
        });
        return redirect('/atelier/staff');
    }

    /** Блокировка сразу завершает все сессии сотрудника и гасит выданную ссылку. */
    public function block(Request $request, int $id)
    {
        $me = self::admin($request);
        DB::transaction(function () use ($id, $me) {
            $employee = self::lock($id, $me, notSelf: true);
            if ($employee->blocked_at !== null) {
                return;
            }
            $employee->forceFill([
                'blocked_at' => now(), 'invite_token' => null, 'invite_expires_at' => null,
                'session_version' => $employee->session_version + 1,
            ])->save();
            $employee->record('block', null, null, $me->id);
        });
        return redirect('/atelier/staff');
    }

    /** Разблокировка не возвращает прежние сессии: сотрудник входит заново. */
    public function unblock(Request $request, int $id)
    {
        $me = self::admin($request);
        DB::transaction(function () use ($id, $me) {
            $employee = self::lock($id, $me, notSelf: true);
            if ($employee->blocked_at === null) {
                return;
            }
            $employee->forceFill(['blocked_at' => null])->save();
            $employee->record('unblock', null, null, $me->id);
        });
        return redirect('/atelier/staff');
    }

    /** Страница ссылки: задать пароль. Доступна без входа. */
    public function showLink(string $token): Response
    {
        $employee = Employee::byLink($token);
        return Inertia::render('Invite', $employee ? [
            'valid' => true, 'name' => $employee->name, 'email' => $employee->email,
            'role' => Employee::ROLES[$employee->role] ?? $employee->role, 'reset' => $employee->activated_at !== null,
        ] : ['valid' => false]);
    }

    public function acceptLink(Request $request, string $token)
    {
        $password = $request->validate(['password' => 'required|string|min:10|max:200|confirmed'])['password'];
        $employee = DB::transaction(function () use ($token, $password) {
            $employee = Employee::byLink($token, lock: true);
            if (!$employee) {
                Orders::reject('link', 'Ссылка недействительна, попросите администратора выслать новую');
            }
            $first = $employee->activated_at === null;
            // Новый пароль завершает все прежние сессии этого сотрудника.
            $employee->forceFill([
                'password' => Hash::make($password), 'activated_at' => $employee->activated_at ?? now(),
                'invite_token' => null, 'invite_expires_at' => null,
                'session_version' => $employee->session_version + 1,
            ])->save();
            $employee->record($first ? 'activate' : 'password', null, null, $employee->id);
            return $employee;
        });
        StaffSession::start($request, $employee);
        return redirect('/atelier/orders');
    }
}
