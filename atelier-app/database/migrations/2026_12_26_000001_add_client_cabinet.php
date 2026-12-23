<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up(): void
    {
        // Почта клиентки — ключ входа в кабинет: клиентка видит заказы со своей почтой.
        Schema::table('orders', function (Blueprint $table) {
            $table->string('email')->nullable()->index();
        });
        // Заказы, созданные из заявки, получают почту из заявки.
        foreach (DB::table('order_requests')->whereNotNull('order_id')->whereNotNull('email')->get(['order_id', 'email']) as $row) {
            DB::table('orders')->where('id', $row->order_id)->whereNull('email')
                ->update(['email' => mb_strtolower(trim($row->email))]);
        }

        // Кто менял почту заказа: от неё зависит доступ к кабинету.
        Schema::create('order_email_changes', function (Blueprint $table) {
            $table->id();
            $table->foreignId('order_id')->constrained();
            $table->string('from_value')->nullable();
            $table->string('to_value')->nullable();
            $table->foreignId('created_by')->constrained('employees');
            $table->timestamp('created_at');
        });

        // Подтвердить встречу и попросить перенос клиентка может сама: автор такой записи — клиентка, не сотрудник.
        Schema::table('order_meeting_changes', function (Blueprint $table) {
            $table->foreignId('created_by')->nullable()->change();
            $table->boolean('by_client')->default(false);
        });

        // Одноразовые коды входа. Хранится только HMAC кода.
        Schema::create('client_codes', function (Blueprint $table) {
            $table->id();
            $table->string('email')->index();
            $table->string('code_hash', 64);
            $table->unsignedTinyInteger('attempts')->default(0);
            $table->timestamp('expires_at');
            $table->timestamp('used_at')->nullable();
            $table->timestamp('created_at');
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('client_codes');
        // Записи клиенток в истории встреч удаляются: у них нет автора-сотрудника.
        DB::table('order_meeting_changes')->where('by_client', true)->delete();
        Schema::table('order_meeting_changes', function (Blueprint $table) {
            $table->dropColumn('by_client');
        });
        Schema::table('order_meeting_changes', function (Blueprint $table) {
            $table->foreignId('created_by')->nullable(false)->change();
        });
        Schema::dropIfExists('order_email_changes');
        Schema::table('orders', function (Blueprint $table) {
            $table->dropIndex(['email']);
        });
        Schema::table('orders', function (Blueprint $table) {
            $table->dropColumn('email');
        });
    }
};
