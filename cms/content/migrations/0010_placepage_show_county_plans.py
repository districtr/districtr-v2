from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("content", "0009_galleries_and_module_pickers"),
    ]

    operations = [
        migrations.AddField(
            model_name="placepage",
            name="show_county_plans",
            field=models.BooleanField(
                default=False,
                help_text=(
                    "Offer a 'Draw a single county' menu, so visitors can start a "
                    "plan limited to chosen counties. Shows only when the page's "
                    "modules are all in one state and that state has a "
                    "custom-districts module."
                ),
            ),
        ),
    ]
