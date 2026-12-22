<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up(): void
    {
        Schema::table('employees', function (Blueprint $table) {
            $table->string('name')->nullable();
            $table->timestamp('activated_at')->nullable();
            $table->timestamp('blocked_at')->nullable();
            $table->string('invite_token', 64)->nullable()->unique();
            $table->timestamp('invite_expires_at')->nullable();
            $table->unsignedInteger('session_version')->default(0);
        });
        // Учётки, созданные до приглашений, уже действуют.
        DB::table('employees')->update(['activated_at' => DB::raw('coalesce(created_at, CURRENT_TIMESTAMP)')]);

        Schema::create('employee_changes', function (Blueprint $table) {
            $table->id();
            $table->foreignId('employee_id')->constrained('employees');
            $table->string('action');
            $table->string('from_value')->nullable();
            $table->string('to_value')->nullable();
            $table->foreignId('created_by')->constrained('employees');
            $table->timestamp('created_at');
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('employee_changes');
        Schema::table('employees', function (Blueprint $table) {
            $table->dropUnique(['invite_token']);
        });
        Schema::table('employees', function (Blueprint $table) {
            $table->dropColumn(['name', 'activated_at', 'blocked_at', 'invite_token', 'invite_expires_at', 'session_version']);
        });
    }
};
